import { z } from "zod";
import { inventoryId } from "../../application/ebayInventoryPersistence";
import type { planUnpublishedOffer } from "../../application/ebayUnpublishedOffer";

type Plan = Extract<ReturnType<typeof planUnpublishedOffer>, { issue: null }>;

// Strict synthetic observations only. These are not raw eBay response schemas.
// E.g. any listing details, warnings or extra references require review.
const creation = z.strictObject({ status: z.literal(201), offerId: inventoryId });
const observation = z.strictObject({
  status: z.literal(200), offerId: inventoryId, sku: z.string().max(50),
  marketplaceId: z.literal("EBAY_US"), format: z.literal("FIXED_PRICE"),
  offerStatus: z.literal("UNPUBLISHED"),
});

export function compareFakeUnpublishedOffer(plan: Plan, created: unknown, readback: unknown) {
  const id = creation.safeParse(created);
  const read = observation.safeParse(readback);
  const same = id.success && read.success && read.data.offerId === id.data.offerId &&
    read.data.sku === plan.item.sku && read.data.sku === plan.offer.sku &&
    read.data.marketplaceId === plan.offer.marketplaceId && read.data.format === plan.offer.format;
  return {
    simulation: true, ownership: "unproven", canPublish: false, canDelete: false, canRetry: false,
    state: same ? "observed-unpublished" : "needs-review",
    // Preserve a known create reference even when readback is lost or contradicts it.
    createdId: id.success ? id.data.offerId : null,
  } as const;
}
