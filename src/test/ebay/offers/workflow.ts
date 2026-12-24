import { testFingerprint } from "../fingerprint";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { validEbayScopes } from "../../../application/ebayConnection";
import { inventoryDigest } from "../../../application/ebayInventoryPersistence";
import { planUnpublishedOffer } from "../../../application/ebayUnpublishedOffer";
import { isolated, type Database } from "./database";
import { insertItem, insertOffer, inspectPair, matches, removePair, type Fixture } from "./provider";

type Actor = { owner: string; sessionId: string };
type Tx = Parameters<Parameters<Database["transaction"]>[0]>[0];
type Step = "item-intent" | "offer-intent" | "created" | "confirmed" | "cleanup-intent" | "removed" | "review";
type Snapshot = Fixture & { binding: string; step: Step | "ready"; id: string | null; now: number };
type Review = { binding: string; until: number; step: Snapshot["step"] };
type Action = "create" | "lose-readback" | "lose-create" | "recover" | "cleanup";

async function record(tx: Tx, attempt: string, step: Step, id: string | null = null) {
  await tx.execute(sql`INSERT INTO offer_test.history(attempt,step,offer_id) VALUES (${attempt},${step},${id})`);
}

// Every transaction takes the same locks. A new session, connection or saved
// edit invalidates the form. No token, browser-supplied owner or provider URL.
export function simulateOffers(db: Database, name: string, actor: Actor, listingId: string, version: string) {
  async function locked<T>(work: (tx: Tx, s: Snapshot) => Promise<T>, until?: number): Promise<T | null> {
    return db.transaction(async tx => {
      await isolated(tx, name);
      await tx.execute(sql`SET LOCAL lock_timeout = '3s'`);
      const { owner, sessionId } = actor;
      // Opt-in belongs to the test runner. Normal readiness fixtures and
      // ordinary app-created drafts cannot enable this through a form.
      const enabled = await tx.execute(sql`SELECT 1 FROM offer_test.enabled_drafts
        WHERE listing_id=${listingId} AND owner_id=${owner} FOR SHARE`);
      if (enabled.rowCount !== 1) return null;
      const listing = (await tx.execute(sql`
        SELECT title FROM listings WHERE id=${listingId} AND owner_id=${owner}
          AND updated_at=${version}::timestamptz AND status='draft' FOR UPDATE`)).rows[0];
      if (!listing || typeof listing.title !== "string") return null;
      if ((await tx.execute(sql`SELECT 1 FROM marketplace_listings WHERE listing_id=${listingId} AND marketplace='ebay'`)).rowCount) return null;
      const plan = planUnpublishedOffer({ id: listingId, title: listing.title, status: "draft", updatedAt: version, marketplaceListings: [] });
      if (plan.issue) return null;
      const c = (await tx.execute(sql`
        SELECT id, version, seller_id, scopes FROM ebay_connections WHERE owner_id=${owner}
          AND status='connected' AND config_hash=${testFingerprint} AND environment='sandbox'
          AND lease_token IS NULL FOR SHARE`)).rows[0];
      if (!c || typeof c.seller_id !== "string" || !c.seller_id || !Array.isArray(c.scopes) || !validEbayScopes(c.scopes)) return null;
      const binding = inventoryDigest(JSON.stringify(["offer-simulation-v1", owner, sessionId, listingId, plan, c.id, c.version, c.seller_id, c.scopes]));
      const row = (await tx.execute(sql`
        SELECT id,binding FROM offer_test.attempts WHERE listing_id=${listingId} AND owner_id=${owner} FOR UPDATE`)).rows[0];
      if (row && row.binding !== binding) return null;
      const attempt = row ? String(row.id) : randomUUID();
      const last = (await tx.execute(sql`
        SELECT step,offer_id FROM offer_test.history WHERE attempt=${attempt} ORDER BY seq DESC LIMIT 1`)).rows[0];
      if (row && !last) return null;
      const session = await tx.execute(sql`SELECT 1 FROM sessions WHERE id=${sessionId} AND user_id=${owner} FOR SHARE`);
      if (session.rowCount !== 1) return null;
      const clock = async () => {
        const result = await tx.execute(sql`
          SELECT extract(epoch FROM clock_timestamp()) * 1000 AS ms FROM sessions s
          JOIN ebay_connections c ON s.user_id=c.owner_id WHERE s.id=${sessionId} AND s.user_id=${owner}
            AND s.expires_at>clock_timestamp() AND c.access_expires_at>clock_timestamp()
            AND c.refresh_expires_at>clock_timestamp()`);
        return Number(result.rows[0]?.ms);
      };
      const now = await clock();
      if (!Number.isFinite(now) || (until !== undefined && !(now < until && until <= now + 300_000))) return null;
      const state: Snapshot = { plan, binding, seller: c.seller_id, attempt, now,
        step: last ? last.step as Step : "ready", id: last?.offer_id ? String(last.offer_id) : null };
      const value = await work(tx, state);
      // The fake provider is transactional. Roll back this individual step
      // if a wait in its store outlived the session or review.
      const end = await clock();
      if (!Number.isFinite(end) || end >= (until ?? now + 300_000)) throw new Error("Expired test operation.");
      return value;
    });
  }

  async function review(): Promise<Review | null> {
    return locked(async (_, s) => ({ binding: s.binding, until: s.now + 300_000, step: s.step }));
  }

  async function run(form: Review, action: Action) {
    const step = (expected: Snapshot["step"], work: (tx: Tx, s: Snapshot) => Promise<void>) =>
      locked(async (tx, s) => {
        if (s.binding !== form.binding || s.step !== expected) return false;
        await work(tx, s);
        return true;
      }, form.until);

    if (action === "cleanup" && form.step === "confirmed") {
      if (!await step("confirmed", (tx, s) => record(tx, s.attempt, "cleanup-intent", s.id))) return;
      await step("cleanup-intent", async (tx, s) => {
        if (s.id && await removePair(tx, s, s.id)) await record(tx, s.attempt, "removed", s.id);
        else await record(tx, s.attempt, "review");
      });
      return;
    }

    if (form.step === "ready" && ["create", "lose-readback", "lose-create"].includes(action)) {
      // Commit a separate one-shot intent before each fake mutation. A crashed
      // worker leaves a hold. A later request cannot resume either intent.
      if (!await step("ready", async (tx, s) => {
        await tx.execute(sql`INSERT INTO offer_test.attempts VALUES
          (${s.attempt},${actor.owner},${listingId},${s.seller},${s.plan.item.sku},${s.binding})`);
        await record(tx, s.attempt, "item-intent");
      })) return;
      if (!await step("item-intent", async (tx, s) => {
        await record(tx, s.attempt, await insertItem(tx, s) ? "offer-intent" : "review");
      })) return;
      if (!await step("offer-intent", async (tx, s) => {
        const id = await insertOffer(tx, s);
        if (!id || action === "lose-create") await record(tx, s.attempt, "review");
        else await record(tx, s.attempt, "created", id);
      }) || action !== "create") return;
    } else if (form.step !== "created" || action !== "recover") return;

    // Read only the previously acknowledged ID. Never infer it from a SKU.
    await step("created", async (tx, s) => {
      if (s.id && await matches(tx, s, s.id)) await record(tx, s.attempt, "confirmed", s.id);
      else await record(tx, s.attempt, "review");
    });
  }

  async function inspect(form: Review) {
    if (form.step !== "review" && !form.step.endsWith("-intent")) return null;
    return locked(async (tx, s) => {
      if (s.binding !== form.binding || s.step !== form.step) return null;
      return inspectPair(tx, s);
    }, form.until);
  }

  return { review, run, inspect };
}
