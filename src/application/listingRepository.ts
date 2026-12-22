import type { ManualSite } from "../domain/marketplaceListing";
import type { Listing } from "../domain/listing";
import type { OwnerId } from "./owner";
import type { InventoryPage, InventoryQuery } from "./inventory";

export class ListingConflictError extends Error {
  constructor() { super("This listing changed or was deleted. Reload before saving again."); }
}
export class ListingUnavailableError extends Error {
  constructor() { super("Listing not found."); }
}

export interface ListingRepository {
  list(ownerId: OwnerId): Promise<Listing[]>;
  listInventory(ownerId: OwnerId, query: InventoryQuery): Promise<InventoryPage>;
  getById(ownerId: OwnerId, id: string): Promise<Listing | null>;
  create(ownerId: OwnerId, listing: Listing): Promise<Listing>;
  update(ownerId: OwnerId, listing: Listing, expectedUpdatedAt: string): Promise<Listing>;
  setManualPost(ownerId: OwnerId, id: string, site: ManualSite, posted: boolean, version: string): Promise<void>;
  changeStatus(ownerId: OwnerId, id: string, status: Listing["status"], expectedUpdatedAt: string): Promise<void>;
  delete(ownerId: OwnerId, id: string, expectedUpdatedAt?: string): Promise<string[] | void>;
  importListings(ownerId: OwnerId, listings: Listing[]): Promise<{ imported: number; skipped: number }>;
}
