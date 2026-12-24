// Only imported by the disposable restore rehearsal. No provider or HTTP client.
import assert from "node:assert/strict";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { EBAY_SCOPES } from "../src/application/ebayConnection";
import { singleSellerOfferWorkflow } from "../src/application/ebayExistingOfferWorkflow";
import { inventoryDigest } from "../src/application/ebayInventoryPersistence";
import * as schema from "../src/infrastructure/db/schema";
import { DrizzleExistingOfferStore, existingOfferHistory } from "../src/infrastructure/repositories/drizzleEbayExistingOffer";

type Database = NodePgDatabase<typeof schema>;
const sku = "Synthetic_001";
const owner = "owner";
const reply = (data: unknown) => ({ status: 200, bytes: Buffer.from(JSON.stringify(data)), mime: "application/json" });

export async function seedInterruptedOffer(db: Database, listing: { id: string; title: string }) {
  const sessionId = randomUUID();
  const sellerKey = inventoryDigest(randomUUID());
  const configHash = inventoryDigest(randomUUID());
  const envelope = { ciphertext: "synthetic", iv: "synthetic", tag: "synthetic", keyVersion: 1 as const };
  const [base] = EBAY_SCOPES;
  await db.insert(schema.sessions).values({ id: sessionId, userId: owner, token: randomUUID(),
    expiresAt: sql`clock_timestamp()+interval '1 hour'` });
  await db.insert(schema.ebayConnections).values({
    ownerId: owner, id: randomUUID(), version: randomUUID(), sellerId: sellerKey, sellerLabel: "Synthetic",
    configHash, status: "connected", scopes: [base, base + "/sell.account.readonly", base + "/sell.inventory"],
    access: envelope, refresh: envelope, connectedAt: sql`clock_timestamp()`,
    accessExpiresAt: sql`clock_timestamp()+interval '1 hour'`, refreshExpiresAt: sql`clock_timestamp()+interval '1 day'`,
  });

  const item = { sku, product: { title: listing.title }, availability: { shipToLocationAvailability: { quantity: 1 } } };
  let submissions = 0;
  const flow = singleSellerOfferWorkflow(new DrizzleExistingOfferStore(db, configHash), {
    registration: async () => reply({ sellerRegistrationCompleted: true }),
    programs: async () => reply({ programs: [{ programType: "SELLING_POLICY_MANAGEMENT" }] }),
    listInventory: async () => reply({ sellerKey, total: 1, items: [item] }),
    readItem: async () => reply(item),
    inspectCompetition: async () => ({ offers: reply({ total: 0, offers: [] }), groups: "none", listings: "none" }),
    createUnpublished: async () => { submissions++; throw Error("Simulated response loss"); },
    readOffer: async () => { throw Error("No reference"); },
  }, async () => ({ owner, sessionId }), { ownerId: owner, sellerKey });
  const choice = await flow.inspect(listing.id);
  assert(choice?.action === "choose" && choice.options.length === 1 && choice.options[0].sku === sku);
  const review = await flow.select(choice, choice.options[0].id);
  assert(review);
  const result = await flow.confirm(review);
  assert(result.state === "needs-review" && !result.canRetry && submissions === 1);
}

// Restore must keep the protections as well as the rows they protect.
const guards = [
  "ebay_connections.inventory_connection_offboard",
  "ebay_inventory_resources.inventory_resource_guard", "ebay_inventory_resources.inventory_resource_no_truncate",
  "ebay_inventory_attempts.inventory_attempt_guard", "ebay_inventory_attempts.inventory_attempt_no_truncate",
  "ebay_inventory_attempts.inventory_intent_hold",
  "ebay_inventory_evidence.inventory_evidence_guard", "ebay_inventory_evidence.inventory_evidence_no_truncate",
  "ebay_inventory_evidence.inventory_evidence_effect",
].sort();

export async function verifyInterruptedOffer(db: Database, listingId: string) {
  const triggers = await db.execute(sql`SELECT c.relname || '.' || t.tgname AS guard
    FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
    WHERE c.relnamespace='public'::regnamespace AND NOT t.tgisinternal AND t.tgenabled='O'
    AND starts_with(t.tgname,'inventory_')`);
  assert.deepEqual(triggers.rows.map(row => row.guard).sort(), guards);
  const index = await db.execute(sql`SELECT indisunique AND indisvalid AND indisready AND indpred IS NULL
    AND indnkeyatts=2 AND pg_get_indexdef(indexrelid,1,true)='owner_id'
    AND pg_get_indexdef(indexrelid,2,true)='action_hash' AS intact
    FROM pg_index WHERE indrelid='public.ebay_inventory_attempts'::regclass
      AND indexrelid='public.inventory_consumed_action'::regclass`);
  assert.deepEqual(index.rows, [{ intact: true }]);
  assert.equal(await existingOfferHistory(db, owner, listingId), "review");
  assert.equal(await existingOfferHistory(db, "other", listingId), "none");
  const resources = await db.select().from(schema.ebayInventoryResources);
  const attempts = await db.select().from(schema.ebayInventoryAttempts);
  const facts = await db.select().from(schema.ebayInventoryEvidence);
  assert(resources.length === 1 && attempts.length === 1 && facts.length === 1);
  const [resource] = resources, [attempt] = attempts, [fact] = facts;
  assert(resource.historicalListingId === listingId && resource.sku === sku && resource.hold === "seller");
  assert(attempt.state === "conflict" && attempt.operation === "initial-stage");
  assert(attempt.resourceId === resource.id && attempt.intentAt && attempt.payloadDigest && attempt.offerPredecessors === 0);
  assert(fact.attemptId === attempt.id && fact.envelope.outcome === "uncertain" && !fact.envelope.related.length);
  // Compare the entire history in memory, including the consumed action, without reporting identifiers.
  return { resource, attempt, fact };
}
