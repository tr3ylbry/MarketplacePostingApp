import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { EBAY_SCOPES, sameEbayScopes } from "../../application/ebayConnection";
import { planForSku, noOfferMedia, savedOfferId, type OfferActor, type OfferSnapshot, type ItemLookup, type Guard, type OfferStore } from "../../application/ebayExistingOffer";
import { inventoryDigest, inventoryHash, inventoryId } from "../../application/ebayInventoryPersistence";
import { planUnpublishedOffer } from "../../application/ebayUnpublishedOffer";
import { ownerIdSchema } from "../../application/owner";
import * as tables from "../db/schema";
import { DrizzleEbayInventoryRepository } from "./drizzleEbayInventoryRepository";

type Database = NodePgDatabase<typeof tables>;
type Attempt = typeof tables.ebayInventoryAttempts.$inferSelect;
type Evidence = typeof tables.ebayInventoryEvidence.$inferSelect;
const scopes = [...EBAY_SCOPES, EBAY_SCOPES[0] + "/sell.account.readonly", EBAY_SCOPES[0] + "/sell.inventory"];

// Never resume a worker or infer a reference from an inspection. Only a single
// clean, on-time 201 belonging to the same offer intent can open verification.
function reference(parent: Attempt, facts: Evidence[]) {
  const fact = facts[0], e = fact?.envelope;
  if (parent.operation !== "initial-stage" || !parent.intentAt || parent.mediaManifestDigest !== noOfferMedia ||
      parent.state !== "acknowledged" || parent.revision !== 2 || facts.length !== 1 ||
      fact.expectedRevision !== 1 || fact.late || e.kind !== "acknowledgement" || e.httpStatus !== 201 ||
      e.overflow || e.code !== "none" || e.outcome !== "observed" || e.item !== "present" ||
      e.contentDigest !== parent.payloadDigest || e.related.length !== 1 || e.related[0].kind !== "offer") throw Error();
  return savedOfferId(e.related[0].id);
}

function verified(parent: Attempt, read: Attempt, fact: Evidence | undefined, id: string) {
  if (!fact || fact.late || fact.expectedRevision !== 0 || read.operation !== "inspect" ||
      read.revision !== 1 || read.state !== "acknowledged" || read.listingId !== parent.listingId ||
      read.listingVersion !== parent.listingVersion || read.connectionId !== parent.connectionId ||
      read.connectionVersion !== parent.connectionVersion || read.configHash !== parent.configHash ||
      read.grantHash !== parent.grantHash) return false;
  const e = fact.envelope;
  return e.kind === "inspection" && e.code === "none" && e.httpStatus === 200 && !e.overflow &&
    e.outcome === "observed" && e.item === "present" && e.contentDigest === parent.payloadDigest &&
    e.related.length === 1 && e.related[0].kind === "offer" && e.related[0].id === id;
}

export class DrizzleExistingOfferStore implements OfferStore {
  readonly inventory: DrizzleEbayInventoryRepository;
  constructor(private readonly db: Database, private readonly configHash: string) {
    inventoryHash.parse(configHash);
    this.inventory = new DrizzleEbayInventoryRepository(db);
  }

  async time() {
    const result = await this.db.execute(sql`SELECT floor(extract(epoch FROM clock_timestamp())*1000) AS ms`);
    return Number(result.rows[0].ms);
  }

  async snapshot(actor: OfferActor, listingId: string, guard?: Guard, policy: "managed" | "exclusive" = "managed", selection?: ItemLookup): Promise<OfferSnapshot> {
    const owner = ownerIdSchema.parse(actor.owner), session = inventoryId.parse(actor.sessionId);
    inventoryId.parse(listingId);
    return this.db.transaction(async tx => {
      await tx.execute(sql`SET LOCAL lock_timeout = '3s'`);
      const { listings, ebayConnections, ebayInventoryResources, ebayInventoryAttempts, ebayInventoryEvidence } = tables;
      const [listing] = await tx.select({ title: listings.title, updatedAt: listings.updatedAt }).from(listings)
        .where(sql`id=${listingId} AND owner_id=${owner} AND status='draft' AND 'ebay'=ANY(selected_platforms)`).for("update");
      if (!listing || (await tx.execute(sql`SELECT 1 FROM marketplace_listings
          WHERE listing_id=${listingId} AND marketplace='ebay' LIMIT 1`)).rowCount) throw Error();
      const derived = planUnpublishedOffer({ id: listingId, title: listing.title, status: "draft",
        updatedAt: new Date(listing.updatedAt).toISOString(), marketplaceListings: [] });
      if (derived.issue !== null || (selection && policy !== "exclusive")) throw Error();
      const selectedSku = selection && "sku" in selection ? selection.sku : undefined;
      const lookup = selectedSku ?? derived.item.sku;

      const [c] = await tx.select({ id: ebayConnections.id, version: ebayConnections.version,
        seller: ebayConnections.sellerId, scopes: ebayConnections.scopes,
        grant: sql<string>`public.real_media_grant_version(scopes)` }).from(ebayConnections)
        .where(sql`owner_id=${owner} AND status='connected' AND environment='sandbox'
          AND config_hash=${this.configHash} AND lease_token IS NULL AND lease_until IS NULL`).for("update");
      if (!c || !sameEbayScopes(c.scopes, scopes)) throw Error();
      const seller = inventoryHash.parse(c.seller);
      const binding = { ownerId: owner, listingId, listingVersion: derived.listingVersion,
        environment: "sandbox" as const, sellerKey: seller, connectionId: c.id,
        connectionVersion: c.version, configHash: this.configHash, grantHash: c.grant };

      await tx.execute(sql`SELECT pg_advisory_xact_lock(hashtextextended('inventory:sandbox:' || ${seller},0))`);
      // A detached listing or seller change cannot clear earlier history.
      const resources = await tx.select().from(ebayInventoryResources)
        .where(sql`(seller_key=${seller} AND (lower(sku COLLATE "C")=lower(${lookup}::text COLLATE "C") OR (${policy === 'managed'} AND hold='seller')))
          OR (owner_id=${owner} AND historical_listing_id=${listingId})`).limit(2).for("update");
      const resource = resources[0];
      // Recovery follows the immutable saved resource, never today's search.
      const plan = policy === "exclusive"
        ? planForSku(derived, selectedSku ?? resource?.sku ?? derived.item.sku) : derived;
      let savedId: string | null = null, intent: string | null = null;
      let legacyParent = false;
      let lease = Infinity;
      if (resource) {
        if (resources.length !== 1 || resource.ownerId !== owner || resource.sellerKey !== seller ||
            resource.historicalListingId !== listingId || resource.currentListingId !== listingId || resource.currentConnectionId !== c.id ||
            resource.sku !== plan.item.sku || resource.retiredAt) throw Error();
        const history = await tx.select().from(ebayInventoryAttempts)
          .where(sql`resource_id=${resource.id}`).orderBy(ebayInventoryAttempts.ordinal).limit(3).for("update");
        if (!history.length || history.length > 2) throw Error();
        for (const a of history) {
          if (a.ownerId !== owner || a.listingId !== listingId || new Date(a.listingVersion).toISOString() !== plan.listingVersion ||
              a.connectionId !== c.id || a.connectionVersion !== c.version || a.grantHash !== c.grant ||
              a.configHash !== this.configHash) throw Error();
        }
        const facts = await tx.select().from(ebayInventoryEvidence).where(sql`resource_id=${resource.id}`).limit(3);
        const parent = history[0];
        legacyParent = parent.offerPredecessors === null;
        if (guard) {
          const { claim, phase } = guard, a = history[history.length - 1];
          if (claim.resourceId !== resource.id || a.id !== claim.id || a.revision !== claim.revision ||
              a.claimHash !== inventoryDigest(claim.token) || a.actionHash !== claim.actionHash ||
              a.sessionHash !== claim.sessionHash || a.operation !== (history.length === 1 ? "initial-stage" : "inspect") ||
              a.state !== (phase === "verified" ? "acknowledged" : phase)) throw Error();
          lease = Date.parse(a.leaseUntil);
          if (phase === "fenced" && (history.length !== 1 || !a.intentAt ||
              a.payloadDigest !== guard.digest || a.mediaManifestDigest !== noOfferMedia)) throw Error();
        } else if (history.length !== 1) throw Error();

        if (!guard || history.length === 2) {
          savedId = reference(parent, facts.filter(f => f.attemptId === parent.id));
          if (guard?.phase === "verified" && !verified(parent, history[1], facts.find(f => f.attemptId === history[1].id), savedId)) throw Error();
          intent = parent.payloadDigest;
          if (resource.hold !== "seller" || facts.length !== (guard?.phase === "verified" ? 2 : 1)) throw Error();
        } else if (facts.length || resource.hold !== (guard.phase === "fenced" ? "seller" : "none")) throw Error();
      } else if (guard) throw Error();

      let predecessors: number | null = null;
      if (policy === "exclusive") {
        // All other seller history must still be clean. Exclude only this
        // exact resource, whose claims and evidence were checked above.
        const prior = await tx.execute(sql`SELECT public.verified_offer_count(
          ${seller}, ${owner}, ${resource?.id ?? null}, ${c.id}, ${c.version},
          ${this.configHash}, ${c.grant}, ${savedId}) AS n`);
        predecessors = Number(prior.rows[0].n);
        if (!Number.isSafeInteger(predecessors) || predecessors < 0) throw Error();
        // An old saved reference may still be inspected, but its inspection
        // can never qualify a later creation.
        if (legacyParent) predecessors = null;
      }
      // Filter suggestions under the same lock as the history check. A later
      // reservation still has to pass the current snapshot and SQL trigger.
      const unavailable: string[] = [];
      if (selection && "candidates" in selection) {
        if (!selection.candidates.length || selection.candidates.length > 50) throw Error();
        const keys = selection.candidates.map(sku => sql`${sku.toLowerCase()}`);
        const used = await tx.select({ sku: ebayInventoryResources.sku }).from(ebayInventoryResources)
          .where(sql`seller_key=${seller} AND lower(sku COLLATE "C") IN (${sql.join(keys, sql`, `)})`);
        unavailable.push(...used.map(row => row.sku.toLowerCase()));
      }
      const locked = await tx.execute(sql`SELECT 1 FROM sessions WHERE user_id=${owner} AND id=${session} FOR SHARE`);
      if (locked.rowCount !== 1) throw Error();
      const clock = (await tx.execute(sql`SELECT floor(extract(epoch FROM clock_timestamp())*1000) AS now,
        extract(epoch FROM least(s.expires_at,c.access_expires_at,c.refresh_expires_at))*1000 AS until
        FROM sessions s JOIN ebay_connections c ON c.owner_id=s.user_id
        WHERE s.user_id=${owner} AND s.id=${session}`)).rows[0];
      const now = Number(clock.now), until = Math.min(Number(clock.until), lease);
      if (!Number.isFinite(now) || !Number.isFinite(until) || now >= until) throw Error();
      return { plan, binding, unavailable, savedId, intent, now, until, predecessors };
    });
  }
}

// Historical owner-only projection. No seller, remote ID, session, credential
// or dispatch permission leaves the repository. Never infer current eBay state.
export async function existingOfferHistory(db: Database, owner: string, listingId: string) {
  ownerIdSchema.parse(owner);
  inventoryId.parse(listingId);
  const { ebayInventoryResources, ebayInventoryAttempts, ebayInventoryEvidence } = tables;
  return db.transaction(async tx => {
    const resources = await tx.select({ id: ebayInventoryResources.id }).from(ebayInventoryResources)
      .where(sql`owner_id=${owner} AND historical_listing_id=${listingId}`).limit(2);
    if (!resources.length) return "none" as const;
    if (resources.length !== 1) return "review" as const;
    const attempts = await tx.select().from(ebayInventoryAttempts)
      .where(sql`owner_id=${owner} AND resource_id=${resources[0].id}`)
      .orderBy(ebayInventoryAttempts.ordinal).limit(3);
    if (!attempts.length || attempts.length > 2) return "review" as const;
    const facts = await tx.select().from(ebayInventoryEvidence)
      .where(sql`owner_id=${owner} AND resource_id=${resources[0].id}`).limit(3);
    const [parent, read] = attempts;
    try {
      const id = reference(parent, facts.filter(f => f.attemptId === parent.id));
      if (!read && facts.length === 1) return "saved" as const;
      if (read && facts.length === 2 && verified(parent, read, facts.find(f => f.attemptId === read.id), id)) {
        return "observed" as const;
      }
    } catch { /* Missing or inconsistent creation evidence. */ }
    return "review" as const;
  }, { isolationLevel: "repeatable read", accessMode: "read only" });
}
