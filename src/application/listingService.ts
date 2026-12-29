import { manualPostPrefix, manualSiteSchema } from "../domain/marketplaceListing";
import { parseListingAmount, type Money } from "../domain/money";
import { z } from "zod";
import { createListing, listingInputSchema, listingSchema, listingStatusSchema, updateListing, type Listing } from "../domain/listing";
import { imagesFromNames } from "../domain/listingImage";
import { ListingConflictError, type ListingRepository } from "./listingRepository";
import { ownerIdSchema, type OwnerId } from "./owner";
import type { ImageStorage } from "./imageStorage";
import { cleanupObjects } from "./imageService";
import { inventoryQuerySchema } from "./inventory";

const idSchema = z.string().trim().min(1).max(200);
const validAmount = (money?: Money) => !money || parseListingAmount(money.amount) === money.amount;
const validListingAmounts = (values: Pick<Listing, "askingPrice" | "shippingRate" | "acquisitionCost">) =>
  [values.askingPrice, values.shippingRate, values.acquisitionCost].every(validAmount);
const amountError = "Use USD amounts with at most two decimal places.";
export const listingMutationSchema = listingInputSchema.extend({
  imageNames: z.array(z.string().min(1).max(255)).max(40).default([]),
}).refine(validListingAmounts, amountError);

// Preserve identity exactly. Trimming an import could address a different
// listing, and reserved path segments cannot open the imported record.
const importedListingSchema = listingSchema
  .refine(({ id }) => idSchema.safeParse(id).data === id && ![".", "..", "new"].includes(id)
    && !/[\p{Cc}\p{Cs}]/u.test(id), "Invalid listing identifier.")
  .refine(validListingAmounts, amountError)
  .refine(listing => listing.marketplaceListings.every(row => validAmount(row.priceOverride)), amountError);

export function createListingService(repository: ListingRepository, storage?: ImageStorage) {
  return {
    listListings: (ownerId: OwnerId) => repository.list(ownerIdSchema.parse(ownerId)),
    listInventory: (ownerId: OwnerId, input: unknown) => repository.listInventory(ownerIdSchema.parse(ownerId), inventoryQuerySchema.parse(input)),
    getListing: (ownerId: OwnerId, id: string) => repository.getById(ownerIdSchema.parse(ownerId), idSchema.parse(id)),
    async createListing(ownerId: OwnerId, input: unknown) {
      ownerIdSchema.parse(ownerId);
      const values = listingMutationSchema.parse(input);
      const listing = createListing(values);
      listing.images = imagesFromNames(listing.id, values.imageNames);
      return repository.create(ownerId, listingSchema.parse(listing));
    },
    async updateListing(ownerId: OwnerId, id: string, input: unknown, expectedUpdatedAt: string) {
      ownerIdSchema.parse(ownerId);
      idSchema.parse(id);
      z.iso.datetime().parse(expectedUpdatedAt);
      const values = listingMutationSchema.parse(input);
      const current = await repository.getById(ownerId, id);
      if (!current || current.updatedAt !== expectedUpdatedAt) throw new ListingConflictError();
      const updated = updateListing(current, values);
      // Ensure every accepted edit advances the optimistic-concurrency token.
      updated.updatedAt = new Date(Math.max(Date.now(), Date.parse(current.updatedAt) + 1)).toISOString();
      // Image mutations have their own owner-scoped boundary. A stale form may
      // not remove/replace stored objects by submitting a list of filenames.
      updated.images = current.images;
      return repository.update(ownerId, listingSchema.parse(updated), expectedUpdatedAt);
    },
    async setManualPost(ownerId: OwnerId, id: string, site: unknown, posted: unknown, version: string) {
      await repository.setManualPost(ownerIdSchema.parse(ownerId), idSchema.parse(id), manualSiteSchema.parse(site),
        z.boolean().parse(posted), z.iso.datetime().parse(version));
    },
    async changeStatus(ownerId: OwnerId, id: string, status: unknown, expectedUpdatedAt: string) {
      await repository.changeStatus(ownerIdSchema.parse(ownerId), idSchema.parse(id),
        listingStatusSchema.parse(status), z.iso.datetime().parse(expectedUpdatedAt));
    },
    async deleteListing(ownerId: OwnerId, id: string, expectedUpdatedAt?: string) {
      const paths = await repository.delete(ownerIdSchema.parse(ownerId), idSchema.parse(id), expectedUpdatedAt);
      if (storage && paths) await cleanupObjects(storage, paths);
    },
    async importListings(ownerId: OwnerId, input: unknown) {
      ownerIdSchema.parse(ownerId);
      // Explicit import is the only mutation accepting preserved IDs/history.
      const listings = z.array(importedListingSchema).max(100).parse(input);
      if (listings.some(listing => listing.marketplaceListings.some(row => row.id.startsWith(manualPostPrefix)))) {
        throw new z.ZodError([{ code: "custom", path: ["marketplaceListings"], message: "Reserved local note identifier." }]);
      }
      if (listings.some(listing => listing.images.some(image => image.source.kind !== "filename"))) {
        throw new z.ZodError([{ code: "custom", path: ["images"], message: "Local import accepts filename metadata only." }]);
      }
      return repository.importListings(ownerId, listings);
    },
  };
}
