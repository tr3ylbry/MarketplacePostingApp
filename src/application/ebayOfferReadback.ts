import { z } from "zod";
import type { planUnpublishedOffer } from "./ebayUnpublishedOffer";

type Plan = Extract<ReturnType<typeof planUnpublishedOffer>, { issue: null }>;

const core = {
  offerId: z.string().min(1).max(200),
  sku: z.string().min(1).max(50),
  marketplaceId: z.literal("EBAY_US"),
  format: z.literal("FIXED_PRICE"),
  status: z.literal("UNPUBLISHED"),
  warnings: z.tuple([]).optional(),
};
const expanded = {
  ...core,
  includeCatalogProductDetails: z.literal(false),
  listingDuration: z.literal("GTC"),
  hideBuyerDetails: z.literal(false),
  pricingSummary: z.strictObject({}),
};

// Keep the alternatives closed. Independent optional flags would also admit
// partial sets and policy combinations we have not reviewed.
const observation = z.union([
  z.strictObject({ ...core, includeCatalogProductDetails: z.literal(false).optional() }),
  z.strictObject({ ...expanded, listingPolicies: z.strictObject({}) }),
  z.strictObject({
    ...expanded,
    listingPolicies: z.strictObject({ eBayPlusIfEligible: z.literal(false) }),
    tax: z.strictObject({ applyTax: z.literal(false) }),
  }),
]);

// The caller verifies the seller, durable create acknowledgement, HTTP status
// and response framing. A matching body never grants ownership or write access.
export function matchesUnpublishedOffer(plan: Plan, acknowledgedId: string, body: unknown): boolean {
  const read = observation.safeParse(body);
  return read.success && read.data.offerId === acknowledgedId &&
    read.data.sku === plan.item.sku && read.data.sku === plan.offer.sku &&
    read.data.marketplaceId === plan.offer.marketplaceId && read.data.format === plan.offer.format &&
    plan.offer.includeCatalogProductDetails === false;
}
