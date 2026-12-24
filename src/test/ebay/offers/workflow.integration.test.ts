import { testFingerprint } from "../fingerprint";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import { EBAY_SCOPES } from "../../../application/ebayConnection";
import { ebaySku } from "../../../application/ebayPreparationMapping";
import * as schema from "../../../infrastructure/db/schema";
import { DrizzleListingRepository } from "../../../infrastructure/repositories/drizzleListingRepository";
import { disposableInventoryDatabase } from "../../disposableInventoryDatabase";
import { listingFixture } from "../../fixtures";
import { installOfferFixtures } from "./database";
import { simulateOffers } from "./workflow";

let isolated: Awaited<ReturnType<typeof disposableInventoryDatabase>>;
let name: string;
beforeAll(async () => {
  isolated = await disposableInventoryDatabase();
  name = (await isolated.pool.query("SELECT current_database() AS name")).rows[0].name;
  await installOfferFixtures(isolated.db, name);
}, 30_000);
afterAll(async () => { if (isolated) await isolated.close(); });

async function fixture() {
  const { db } = isolated;
  const actor = { owner: randomUUID(), sessionId: randomUUID() }, seller = randomUUID();
  const { owner, sessionId } = actor;
  const listings = new DrizzleListingRepository(db);
  const later = new Date(Date.now() + 600_000);
  const envelope = { ciphertext: "synthetic", iv: "synthetic", tag: "synthetic", keyVersion: 1 } as const;
  await db.insert(schema.users).values({ id: owner, name: "Fixture", email: owner + "@example.invalid" });
  await db.insert(schema.sessions).values({ id: sessionId, userId: owner, token: randomUUID(), expiresAt: later });
  await db.insert(schema.ebayConnections).values({
    ownerId: owner, id: randomUUID(), version: randomUUID(), sellerId: seller, sellerLabel: "Test",
    configHash: testFingerprint, status: "connected", scopes: [...EBAY_SCOPES],
    access: envelope, refresh: envelope, connectedAt: new Date().toISOString(),
    accessExpiresAt: later.toISOString(), refreshExpiresAt: later.toISOString(),
  });
  const listing = await listings.create(owner, listingFixture());
  await db.execute(sql`INSERT INTO offer_test.enabled_drafts VALUES (${listing.id}, ${owner})`);
  const sim = simulateOffers(db, name, actor, listing.id, listing.updatedAt);
  const form = (await sim.review())!;
  const history = async () => (await db.execute(sql`
    SELECT step FROM offer_test.history h JOIN offer_test.attempts a ON a.id=h.attempt
    WHERE a.owner_id=${owner} ORDER BY seq`)).rows.map(row => row.step);
  const counts = async () => (await db.execute(sql`
    SELECT (SELECT count(*)::int FROM offer_test.items WHERE seller=${seller}) items,
      (SELECT count(*)::int FROM offer_test.offers WHERE seller=${seller}) offers`)).rows[0];
  return { actor, seller, listing, listings, sim, form, history, counts };
}

it("serializes duplicate creation and removal, preserving the draft and one-shot history", async () => {
  const { sim, form, history, counts, actor, listing, listings } = await fixture();
  expect(form.step).toBe("ready");
  await Promise.all([sim.run(form, "create"), sim.run(form, "create")]);
  expect(await counts()).toEqual({ items: 1, offers: 1 });
  const remove = (await sim.review())!;
  expect(remove.step).toBe("confirmed");
  await Promise.all([sim.run(remove, "cleanup"), sim.run(remove, "cleanup")]);
  await sim.run(form, "create");
  expect(await counts()).toEqual({ items: 0, offers: 0 });
  expect(await history()).toEqual(["item-intent","offer-intent","created","confirmed","cleanup-intent","removed"]);
  expect(await listings.getById(actor.owner, listing.id)).toEqual(listing);
  expect(await isolated.db.select().from(schema.ebayInventoryResources)).toEqual([]);
});

it("recovers from saved ID after reload without another mutation", async () => {
  const { actor, listing, sim, form, history, counts } = await fixture();
  await sim.run(form, "lose-readback");
  const reloaded = simulateOffers(isolated.db, name, actor, listing.id, listing.updatedAt);
  const recovery = (await reloaded.review())!;
  expect(recovery.step).toBe("created");
  await reloaded.run(recovery, "cleanup");
  await Promise.all([sim.run(recovery, "recover"), reloaded.run(recovery, "recover")]);
  expect(await counts()).toEqual({ items: 1, offers: 1 });
  expect(await history()).toEqual(["item-intent", "offer-intent", "created", "confirmed"]);
});

it("never adopts an offer after losing the create response, even when it is the only match", async () => {
  const { sim, form, counts, history } = await fixture();
  await sim.run(form, "lose-create");
  const held = (await sim.review())!;
  expect(held.step).toBe("review");
  await sim.run(form, "create");
  await sim.run({ ...held, step: "created" }, "recover");
  await sim.run({ ...held, step: "confirmed" }, "cleanup");
  expect(await counts()).toEqual({ items: 1, offers: 1 });
  expect(await history()).toEqual(["item-intent", "offer-intent", "review"]);
});

it("preserves a colliding item without inserting an offer", async () => {
  const { seller, listing, sim, form, counts, history } = await fixture();
  const { db } = isolated;
  await db.execute(sql`INSERT INTO offer_test.items VALUES (${seller},${ebaySku(listing.id)},${randomUUID()},'{"original":true}')`);
  await sim.run(form, "create");
  expect(await history()).toEqual(["item-intent","review"]);
  expect(await sim.inspect((await sim.review())!)).toEqual({ creation: "no-intent", item: "different", offer: "absent" });
  expect(await counts()).toEqual({ items: 1, offers: 0 });
  expect((await db.execute(sql`SELECT body FROM offer_test.items WHERE seller=${seller}`)).rows[0].body).toEqual({ original: true });
});

it.each(["create", "lose-readback"] as const)("refuses a published offer at cleanup or verification (%s)", async mode => {
  const { seller, sim, form, counts } = await fixture();
  await sim.run(form, mode);
  const next = (await sim.review())!;
  await isolated.db.execute(sql`UPDATE offer_test.offers SET status='PUBLISHED' WHERE seller=${seller}`);
  await sim.run(next, mode === "create" ? "cleanup" : "recover");
  expect((await sim.review())?.step).toBe("review");
  expect(await counts()).toEqual({ items: 1, offers: 1 });
});

it.each(["item","offer","reference","attempt"])("refuses changed %s at removal", async kind => {
  const { seller, sim, form, counts } = await fixture();
  await sim.run(form, "create");
  const remove = (await sim.review())!;
  const { db } = isolated;
  if (kind === "item") await db.execute(sql`UPDATE offer_test.items SET body='{}' WHERE seller=${seller}`);
  if (kind === "offer") await db.execute(sql`UPDATE offer_test.offers SET body='{}' WHERE seller=${seller}`);
  if (kind === "reference") await db.execute(sql`UPDATE offer_test.offers SET id=${randomUUID()} WHERE seller=${seller}`);
  if (kind === "attempt") await db.execute(sql`UPDATE offer_test.items SET attempt=${randomUUID()} WHERE seller=${seller}`);
  await sim.run(remove, "cleanup");
  expect((await sim.review())?.step).toBe("review");
  expect(await counts()).toEqual({ items: 1, offers: 1 });
});

it("rejects cross-owner and wrong-session access and stale forms", async () => {
  const { actor, listing, sim, form, counts, history } = await fixture();
  const other = await fixture();
  for (const stranger of [other.actor, { ...actor, sessionId: other.actor.sessionId }]) {
    const wrong = simulateOffers(isolated.db, name, stranger, listing.id, listing.updatedAt);
    expect(await wrong.review()).toBeNull();
    await wrong.run(form, "create");
  }
  await sim.run({ ...form, until: 1 }, "create");
  await sim.run(other.form, "create");
  await sim.run({ ...form, step: "confirmed" }, "cleanup");
  expect(await history()).toEqual([]);
  expect(await counts()).toEqual({ items: 0, offers: 0 });
});

it.each(["disconnect","reconnect","edit","expired","deleted"])("holds recovery after %s", async event => {
  const { actor, listing, listings, sim, form, counts, history } = await fixture();
  const { db } = isolated;
  await sim.run(form, "lose-readback");
  const saved = (await sim.review())!;
  if (event === "disconnect") await db.execute(sql`UPDATE ebay_connections SET status='disconnected' WHERE owner_id=${actor.owner}`);
  if (event === "reconnect") await db.execute(sql`UPDATE ebay_connections SET version=${randomUUID()} WHERE owner_id=${actor.owner}`);
  if (event === "expired") await db.execute(sql`UPDATE sessions SET expires_at=clock_timestamp() WHERE id=${actor.sessionId}`);
  if (event === "deleted") await listings.delete(actor.owner, listing.id);
  if (event === "edit") await db.execute(sql`UPDATE listings SET title='Changed title' WHERE id=${listing.id}`);
  await sim.run(saved, "recover");
  expect(await sim.review()).toBeNull();
  expect(await history()).toEqual(["item-intent","offer-intent","created"]);
  expect(await counts()).toEqual({ items: 1, offers: 1 });
});

it("requires the exact disposable database before test setup", async () => {
  await expect(installOfferFixtures(isolated.db, "wrong_test")).rejects.toThrow("Disposable");
});

it("retains cleanup intent and rolls back both test deletions on interrupted removal", async () => {
  const { sim, form, counts, history } = await fixture();
  await sim.run(form, "create");
  const remove = (await sim.review())!;
  await isolated.db.execute(sql`
    CREATE FUNCTION offer_test.interrupt() RETURNS trigger LANGUAGE plpgsql AS $$
      BEGIN RAISE EXCEPTION 'simulated interruption'; END; $$;
    CREATE TRIGGER interrupted BEFORE DELETE ON offer_test.items FOR EACH ROW EXECUTE FUNCTION offer_test.interrupt()`);
  try {
    await expect(sim.run(remove, "cleanup")).rejects.toThrow();
  } finally {
    await isolated.db.execute(sql`DROP TRIGGER interrupted ON offer_test.items`);
  }
  await sim.run(remove, "cleanup");
  expect(await counts()).toEqual({ items: 1, offers: 1 });
  expect(await history()).toEqual(["item-intent","offer-intent","created","confirmed","cleanup-intent"]);
});

it("does not create from a review that expired while waiting on the listing", async () => {
  const { sim, form, counts, listing, history } = await fixture();
  const client = await isolated.pool.connect();
  let waiting: Promise<void> | undefined;
  try {
    await client.query("BEGIN");
    const row = await client.query("SELECT pg_backend_pid() blocker, extract(epoch from clock_timestamp())*1000 AS ms FROM listings WHERE id=$1 FOR UPDATE", [listing.id]);
    const until = Number(row.rows[0].ms) + 750;
    waiting = sim.run({ ...form, until }, "create");
    await vi.waitFor(async () => {
      const check = await isolated.pool.query("SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))", [row.rows[0].blocker]);
      expect(check.rowCount).toBeGreaterThan(0);
    }, { timeout: 1500 });
    await client.query("SELECT pg_sleep_until(to_timestamp($1::double precision / 1000))", [until]);
  } finally {
    await client.query("ROLLBACK");
    client.release();
    await waiting;
  }
  expect(await history()).toEqual([]);
  expect(await counts()).toEqual({ items: 0, offers: 0 });
});

it("inspects an unpublished candidate after a lost response without adopting it, exposing IDs or altering history", async () => {
  const { sim, form, history, counts, actor, listing } = await fixture();
  expect(await sim.inspect(form)).toBeNull();
  await sim.run(form, "lose-create");
  const held = (await sim.review())!;
  const before = await history();
  const report = { creation: "unknown", item: "consistent", offer: "candidate" };
  expect(await sim.inspect(held)).toEqual(report);
  expect(await sim.inspect(held)).toEqual(report);
  expect(await sim.inspect({ ...held, until: 1 })).toBeNull();
  expect(await sim.inspect(form)).toBeNull();
  const other = await fixture();
  expect(await simulateOffers(isolated.db, name, other.actor, listing.id, listing.updatedAt).inspect(held)).toBeNull();
  expect(await sim.inspect({ ...held, binding: other.form.binding })).toBeNull();
  expect(await sim.review()).toMatchObject({ step: "review" });
  expect(await history()).toEqual(before);
  expect(await counts()).toEqual({ items: 1, offers: 1 });
  await isolated.db.execute(sql`UPDATE sessions SET expires_at=clock_timestamp() WHERE id=${actor.sessionId}`);
  expect(await sim.inspect(held)).toBeNull();
});

it("a later matching or empty observation cannot resolve conflicting saved evidence", async () => {
  const { sim, seller, form, history } = await fixture();
  const { db } = isolated;
  await sim.run(form, "lose-readback");
  const saved = (await sim.review())!;
  await db.execute(sql`UPDATE offer_test.offers SET status='PUBLISHED' WHERE seller=${seller}`);
  await sim.run(saved, "recover");
  const held = (await sim.review())!;
  expect(await sim.inspect(held)).toEqual({ creation: "saved", item: "consistent", offer: "unsafe-status" });
  await db.execute(sql`UPDATE offer_test.offers SET status='UNPUBLISHED' WHERE seller=${seller}`);
  expect((await sim.inspect(held))?.offer).toBe("known");
  await db.execute(sql`UPDATE offer_test.offers SET id=${randomUUID()} WHERE seller=${seller}`);
  expect((await sim.inspect(held))?.offer).toBe("different");
  await db.execute(sql`DELETE FROM offer_test.offers WHERE seller=${seller}`);
  await db.execute(sql`DELETE FROM offer_test.items WHERE seller=${seller}`);
  expect(await sim.inspect(held)).toEqual({ creation: "saved", item: "absent", offer: "absent" });
  await sim.run(form, "create");
  expect(await history()).toEqual(["item-intent","offer-intent","created","review"]);
});

it("blocks stale actions after the test runner withdraws draft eligibility", async () => {
  const { sim, form, history, listing } = await fixture();
  await isolated.db.execute(sql`DELETE FROM offer_test.enabled_drafts WHERE listing_id=${listing.id}`);
  expect(await sim.review()).toBeNull();
  await sim.run(form, "create");
  expect(await history()).toEqual([]);
});
