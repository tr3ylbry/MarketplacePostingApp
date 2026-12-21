import type { Listing } from "../domain/listing";
import { ebaySku } from "./ebayPreparationMapping";

// A projection of an already owner-scoped, saved listing. Never accept this
// back as authority to write, or use a minimal item to replace an existing SKU.
export function planUnpublishedOffer(listing: Pick<Listing, "id" | "status" | "title" | "updatedAt" | "marketplaceListings">) {
  const closed = {
    environment: "sandbox", listingVersion: listing.updatedAt,
    canStage: false, canCreateOffer: false, canPublish: false, canDelete: false,
  } as const;
  if (listing.status !== "draft") return { ...closed, issue: "not-draft" } as const;
  if (listing.marketplaceListings.some(row => row.marketplace === "ebay")) {
    return { ...closed, issue: "existing-record" } as const;
  }
  const title = listing.title.trim();
  if (!title || title.length > 80) return { ...closed, issue: "title" } as const;

  const sku = ebaySku(listing.id);
  return {
    ...closed, issue: null,
    item: {
      sku,
      fields: {
        product: { title },
        availability: { shipToLocationAvailability: { quantity: 1 } },
      },
    },
    offer: {
      sku, marketplaceId: "EBAY_US", format: "FIXED_PRICE",
      // eBay otherwise defaults this to true. Supply no catalog identifiers.
      includeCatalogProductDetails: false,
    },
  } as const;
}
