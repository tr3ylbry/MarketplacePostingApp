import { marketplaceSchema } from "../domain/marketplaceListing";
import { z } from "zod";
import { listingStatusSchema, type Listing } from "../domain/listing";

export const INVENTORY_PAGE_SIZE = 25;
export const MAX_INVENTORY_QUERY_LENGTH = 100;
export const destinationFilterSchema = z.union([marketplaceSchema, z.literal("manual-notes"), z.literal("closed-notes")]);
export type DestinationFilter = z.infer<typeof destinationFilterSchema>;
export const inventorySortSchema = z.enum(["updated", "price-low", "price-high", "oldest"]);
export type InventorySort = z.infer<typeof inventorySortSchema>;
export const inventoryQuerySchema = z.object({
  query: z.string().trim().max(MAX_INVENTORY_QUERY_LENGTH)
    .refine(value => value.length > MAX_INVENTORY_QUERY_LENGTH || ![...value].some(character => character.charCodeAt(0) < 32 || character.charCodeAt(0) === 127), "Search cannot contain control characters.").default(""),
  sort: inventorySortSchema.optional(),
  status: listingStatusSchema.optional(),
  destination: destinationFilterSchema.optional(),
  page: z.number().int().min(1).max(Number.MAX_SAFE_INTEGER).default(1),
}).strict();
export type InventoryQuery = z.infer<typeof inventoryQuerySchema>;
export type ListingSummary = Pick<Listing, "id" | "title" | "askingPrice" | "status" | "condition" | "createdAt" | "updatedAt" | "selectedPlatforms"> & { categoryLabel: string; coverId?: string | null };
export interface InventoryPage {
  items: ListingSummary[];
  query: string;
  page: number;
  pageSize: typeof INVENTORY_PAGE_SIZE;
  totalPages: number;
  matchingCount: number;
  overview?: { active: number; draft: number; sold: number; openValue: string };
}
