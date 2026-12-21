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
  }).state === "observed-unpublished";
}

export async function removePair(tx: Tx, fixture: Fixture, id: string) {
  if (!await matches(tx, fixture, id)) return false;
  const offer = await tx.execute(sql`DELETE FROM offer_test.offers WHERE id=${id} AND attempt=${fixture.attempt} AND status='UNPUBLISHED'`);
  const item = await tx.execute(sql`DELETE FROM offer_test.items WHERE attempt=${fixture.attempt}`);
  if (offer.rowCount !== 1 || item.rowCount !== 1) throw new Error("Test pair changed.");
  return true;
}
