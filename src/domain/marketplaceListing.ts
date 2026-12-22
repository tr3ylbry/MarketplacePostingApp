import { z } from "zod";
import { moneySchema } from "./money";

export const marketplaceSchema = z.enum([
  "ebay", "craigslist", "reverb", "offerup", "facebook-marketplace",
]);
export type Marketplace = z.infer<typeof marketplaceSchema>;
export const publicationStatusSchema = z.enum([
  "draft", "ready", "published", "sold", "error", "needs-renewal",
]);
export const providerStateSchema = z.string().regex(/^[a-z][a-z0-9_-]{0,63}$/);
export const marketplaceListingSchema = z.object({
  id: z.string().min(1),
  listingId: z.string().min(1),
  marketplace: marketplaceSchema,
  status: publicationStatusSchema,
  externalListingId: z.string().optional(),
  externalUrl: z.string().optional(),
  priceOverride: moneySchema.optional(),
  publishedAt: z.iso.datetime().optional(),
  lastSyncedAt: z.iso.datetime().optional(),
  providerEnvironment: z.enum(["sandbox", "live"]).optional(),
  providerShopId: z.string().min(1).optional(),
  providerState: providerStateSchema.optional(),
  providerCheckedAt: z.iso.datetime().optional(),
});
export type MarketplaceListing = z.infer<typeof marketplaceListingSchema>;

export function createMarketplaceListing(
  listingId: string,
  marketplace: Marketplace,
): MarketplaceListing {
  return marketplaceListingSchema.parse({
    id: crypto.randomUUID(), listingId, marketplace, status: "draft",
  });
}

// Only manual destinations can carry a user-entered posting note. A note
// never identifies a remote resource or attests to its current status.
export const manualSiteSchema = marketplaceSchema.extract(["craigslist", "offerup", "facebook-marketplace"]);
export type ManualSite = z.infer<typeof manualSiteSchema>;
export const manualPostPrefix = "local-note-v1:";
export function isManualNote(row: MarketplaceListing) {
  return manualSiteSchema.safeParse(row.marketplace).success && row.id.startsWith(manualPostPrefix)
    && row.status === "published" && !!row.publishedAt && row.externalListingId === undefined && row.externalUrl === undefined
    && row.providerShopId === undefined && row.providerEnvironment === undefined && row.providerState === undefined && row.providerCheckedAt === undefined
    && row.priceOverride === undefined && row.lastSyncedAt === undefined;
}
