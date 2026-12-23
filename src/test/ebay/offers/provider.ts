import { z } from "zod";
import { randomUUID } from "node:crypto";
import { sql } from "drizzle-orm";
import type { planUnpublishedOffer } from "../../../application/ebayUnpublishedOffer";
import { compareFakeUnpublishedOffer } from "../unpublishedOfferObservation";
import type { Database } from "./database";

export type Fixture = {
  attempt: string;
  seller: string;
  plan: Extract<ReturnType<typeof planUnpublishedOffer>, { issue: null }>;
};
type Tx = Pick<Database, "execute">;

// A separate fake store. Insert-only creation and exact conditional cleanup
// are simulator guarantees. Neither is evidence of an eBay precondition.
export async function insertItem(tx: Tx, { attempt, seller, plan }: Fixture) {
  const result = await tx.execute(sql`
    INSERT INTO offer_test.items VALUES (${seller}, ${plan.item.sku}, ${attempt}, ${JSON.stringify(plan.item.fields)}::jsonb)
    ON CONFLICT DO NOTHING RETURNING sku`);
  return result.rowCount === 1;
}

export async function insertOffer(tx: Tx, { attempt, seller, plan }: Fixture) {
  const id = randomUUID();
  const result = await tx.execute(sql`
    INSERT INTO offer_test.offers
    SELECT ${id}::uuid, seller, sku, attempt, ${JSON.stringify(plan.offer)}::jsonb, 'UNPUBLISHED'
    FROM offer_test.items WHERE attempt=${attempt} AND seller=${seller} AND sku=${plan.offer.sku}
      AND body=${JSON.stringify(plan.item.fields)}::jsonb FOR UPDATE
    ON CONFLICT DO NOTHING RETURNING id`);
  return result.rowCount === 1 ? id : null;
}

export async function matches(tx: Tx, { attempt, seller, plan }: Fixture, id: string) {
  const result = await tx.execute(sql`
    SELECT o.id, o.sku, o.status FROM offer_test.offers o JOIN offer_test.items i USING (seller,sku,attempt)
    WHERE o.id=${id} AND o.attempt=${attempt} AND o.seller=${seller} AND o.sku=${plan.offer.sku}
      AND o.body=${JSON.stringify(plan.offer)}::jsonb AND i.body=${JSON.stringify(plan.item.fields)}::jsonb
    FOR UPDATE OF i,o`);
  const row = result.rows[0];
  if (!row) return false;
  return compareFakeUnpublishedOffer(plan, { status: 201, offerId: id }, {
    status: 200, offerId: row.id, sku: row.sku, offerStatus: row.status,
    marketplaceId: plan.offer.marketplaceId, format: plan.offer.format,
    // Simulate the explicit disabled settings on reads only. Never add them
    // to a create payload or substitute them for missing provider evidence.
    includeCatalogProductDetails: false, hideBuyerDetails: false, listingDuration: "GTC",
    pricingSummary: {}, listingPolicies: { eBayPlusIfEligible: false }, tax: { applyTax: false },
  }).state === "observed-unpublished";
}

export async function removePair(tx: Tx, fixture: Fixture, id: string) {
  if (!await matches(tx, fixture, id)) return false;
  const offer = await tx.execute(sql`DELETE FROM offer_test.offers WHERE id=${id} AND attempt=${fixture.attempt} AND status='UNPUBLISHED'`);
  const item = await tx.execute(sql`DELETE FROM offer_test.items WHERE attempt=${fixture.attempt}`);
  if (offer.rowCount !== 1 || item.rowCount !== 1) throw new Error("Test pair changed.");
  return true;
}

// One read under one statement snapshot. The test provider enforces one
// item and at most one offer per seller/SKU. No raw reference or payload
// leaves this function, including when either record has been replaced.
export async function inspectPair(tx: Tx, { attempt, seller, plan }: Fixture) {
  const result = await tx.execute(sql`
    SELECT
      CASE WHEN h.offer_id IS NOT NULL THEN 'saved'
           WHEN intent.attempt IS NOT NULL THEN 'unknown' ELSE 'no-intent' END AS creation,
      CASE WHEN i.sku IS NULL THEN 'absent'
           WHEN i.attempt=${attempt} AND i.body=${JSON.stringify(plan.item.fields)}::jsonb THEN 'consistent'
           ELSE 'different' END AS item,
      CASE WHEN o.id IS NULL THEN 'absent'
           WHEN o.status<>'UNPUBLISHED' THEN 'unsafe-status'
           WHEN o.body<>${JSON.stringify(plan.offer)}::jsonb OR o.attempt<>${attempt} THEN 'different'
           WHEN h.offer_id IS NULL THEN 'candidate'
           WHEN h.offer_id=o.id THEN 'known'
           ELSE 'different' END AS offer
    FROM offer_test.attempts a
    LEFT JOIN offer_test.history intent ON intent.attempt=a.id AND intent.step='offer-intent'
    LEFT JOIN offer_test.history h ON h.attempt=a.id AND h.step='created'
    LEFT JOIN offer_test.items i USING (seller, sku)
    LEFT JOIN offer_test.offers o USING (seller, sku)
    WHERE a.id=${attempt} AND a.seller=${seller} AND a.sku=${plan.offer.sku}`);
  return inspection.parse(result.rows[0]);
}

const inspection = z.strictObject({
  creation: z.enum(["no-intent", "unknown", "saved"]),
  item: z.enum(["absent", "consistent", "different"]),
  offer: z.enum(["absent", "unsafe-status", "different", "candidate", "known"]),
});
export type Inspection = z.infer<typeof inspection>;
