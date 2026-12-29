import { and, asc, count, desc, eq, exists, inArray, isNotNull, isNull, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { isManualNote, marketplaceListingSchema, manualPostPrefix, manualSiteSchema, type ManualSite } from "../../domain/marketplaceListing";
import { isClosedListing, type Listing } from "../../domain/listing";
import { ListingConflictError, ListingUnavailableError, type ListingRepository } from "../../application/listingRepository";
import { ownerIdSchema, type OwnerId } from "../../application/owner";
import * as schema from "../db/schema";
import { listingFromRows, listingToRows, publicationFromRow } from "./listingMapping";
import { immediateCleanupPaths, lockOwnedListing, queueCleanup } from "./drizzleImageRepository";
import { INVENTORY_PAGE_SIZE, inventoryQuerySchema, type InventoryPage, type InventoryQuery } from "../../application/inventory";
import { moneySchema } from "../../domain/money";

type Database = NodePgDatabase<typeof schema>;
type Transaction = Parameters<Parameters<Database["transaction"]>[0]>[0];
const { listings, listingImages, marketplaceListings } = schema;

async function insertChildren(tx: Transaction, value: Listing) {
  if (value.images.some(image => image.source.kind !== "filename")) throw new Error("Stored images must be finalized through the image boundary.");
  const { images, publications } = listingToRows(value);
  if (images.length) await tx.insert(listingImages).values(images);
  if (publications.length) await tx.insert(marketplaceListings).values(publications);
}

export class DrizzleListingRepository implements ListingRepository {
  constructor(private readonly db: Database) {}

  private async read(ownerId: OwnerId, id?: string): Promise<Listing[]> {
    ownerIdSchema.parse(ownerId);
    return this.db.transaction(async tx => {
      const rows = await tx.select().from(listings).where(and(eq(listings.ownerId, ownerId), id !== undefined ? eq(listings.id, id) : undefined))
        .orderBy(desc(listings.createdAt), asc(listings.id));
      if (!rows.length) return [];
      const ids = rows.map(row => row.id);
      const [images, publications] = await Promise.all([
        tx.select().from(listingImages).where(inArray(listingImages.listingId, ids)),
        tx.select().from(marketplaceListings).where(inArray(marketplaceListings.listingId, ids)).orderBy(asc(marketplaceListings.id)),
      ]);
      return rows.map(row => listingFromRows(row, images.filter(image => image.listingId === row.id), publications.filter(publication => publication.listingId === row.id)));
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  }

  list(ownerId: OwnerId) { return this.read(ownerId); }
  async getById(ownerId: OwnerId, id: string) { return (await this.read(ownerId, id))[0] ?? null; }

  async listInventory(ownerId: OwnerId, input: InventoryQuery): Promise<InventoryPage> {
    ownerIdSchema.parse(ownerId);
    const { query, page: requestedPage, status, destination, sort } = inventoryQuerySchema.parse(input);
    // Explicit ! escaping makes %, _ and ! literal; backslash is ordinary text.
    const pattern = `%${query.replace(/[!%_]/g, "!$&")}%`;
    // Notes can outlive destination selection. Only this explicit filter
    // probes child rows. EXISTS counts a listing once even with several ads.
    const order = sort === "updated" ? desc(listings.updatedAt)
      : sort === "price-low" ? asc(listings.askingPriceAmount)
      : sort === "price-high" ? desc(listings.askingPriceAmount)
      : sort === "oldest" ? asc(listings.createdAt) : desc(listings.createdAt);
    const siteFilter = destination === "manual-notes" || destination === "closed-notes"
      ? exists(this.db.select({ one: sql`1` }).from(marketplaceListings).where(and(
          eq(marketplaceListings.listingId, listings.id),
          inArray(marketplaceListings.marketplace, manualSiteSchema.options),
          sql`${marketplaceListings.id} like ${manualPostPrefix + "%"}`,
          eq(marketplaceListings.status, "published"), isNotNull(marketplaceListings.publishedAt),
          isNull(marketplaceListings.externalListingId), isNull(marketplaceListings.externalUrl),
          isNull(marketplaceListings.providerEnvironment), isNull(marketplaceListings.providerState),
          isNull(marketplaceListings.providerShopId), isNull(marketplaceListings.providerCheckedAt),
          isNull(marketplaceListings.priceOverrideAmount), isNull(marketplaceListings.lastSyncedAt),
        )))
      : destination ? sql`${destination} = any(${listings.selectedPlatforms})` : undefined;
    const predicate = and(eq(listings.ownerId, ownerId), query ? sql`${listings.title} ilike ${pattern} escape '!'` : undefined,
      status ? eq(listings.status, status) : undefined, siteFilter,
      destination === "closed-notes" ? inArray(listings.status, ["sold", "archived"]) : undefined);
    return this.db.transaction(async tx => {
      const [{ total, ...overview }] = await tx.select({
        total: count(),
        active: sql<number>`count(*) filter (where ${listings.status} = 'active')`.mapWith(Number),
        draft: sql<number>`count(*) filter (where ${listings.status} = 'draft')`.mapWith(Number),
        sold: sql<number>`count(*) filter (where ${listings.status} = 'sold')`.mapWith(Number),
        openValue: sql<string>`coalesce(sum(${listings.askingPriceAmount}::numeric) filter
          (where ${listings.status} in ('active', 'draft')), 0)::text`,
      }).from(listings).where(predicate);
      if (!Number.isSafeInteger(total) || total < 0) throw new Error("Inventory count is unsupported.");
      const totalPages = Math.max(1, Math.ceil(total / INVENTORY_PAGE_SIZE));
      const page = Math.min(requestedPage, totalPages);
      // OFFSET is derived only after the matching count clamps the validated request.
      const rows = await tx.select({
        id: listings.id, title: listings.title, askingPriceAmount: listings.askingPriceAmount, currency: listings.currency,
        selectedPlatforms: listings.selectedPlatforms, status: listings.status, condition: listings.condition, createdAt: listings.createdAt, updatedAt: listings.updatedAt,
        // Explicitly qualify the outer ID. In a single-table projection Drizzle
        // otherwise strips its qualifier and the subquery compares two image columns.
        coverId: sql<string | null>`(select cover.id from ${listingImages} as cover
          where cover.listing_id = ${listings}.id and cover.storage_provider = 'vercel-blob'
          order by cover.sort_order limit 1)`,
        categoryLabel: sql<string>`coalesce(nullif(${listings.marketplaceDetails}->>'ebayCategory', ''),
          nullif(${listings.marketplaceDetails}->>'offerupCategory', ''), nullif(${listings.marketplaceDetails}->>'facebookCategory', ''),
          nullif(${listings.marketplaceDetails}->>'craigslistCategory', ''), nullif(${listings.marketplaceDetails}->>'reverbCategory', ''), 'No Category')`,
      }).from(listings).where(predicate).orderBy(order, asc(listings.id))
        .limit(INVENTORY_PAGE_SIZE).offset((page - 1) * INVENTORY_PAGE_SIZE);
      return { items: rows.map(row => ({ id: row.id, title: row.title, coverId: row.coverId,
        askingPrice: moneySchema.parse({ amount: Number(row.askingPriceAmount), currency: row.currency }),
        selectedPlatforms: row.selectedPlatforms, status: row.status, condition: row.condition, createdAt: new Date(row.createdAt).toISOString(), updatedAt: new Date(row.updatedAt).toISOString(), categoryLabel: row.categoryLabel,
      })), query, page, pageSize: INVENTORY_PAGE_SIZE, totalPages, matchingCount: total, overview };
    }, { isolationLevel: "repeatable read", accessMode: "read only" });
  }

  async create(ownerId: OwnerId, listing: Listing) {
    ownerIdSchema.parse(ownerId);
    const { row } = listingToRows(listing);
    await this.db.transaction(async tx => {
      await tx.insert(listings).values({ ...row, ownerId });
      await insertChildren(tx, listing);
    });
    return listing;
  }

  async update(ownerId: OwnerId, listing: Listing, expectedUpdatedAt: string) {
    ownerIdSchema.parse(ownerId);
    const { row } = listingToRows(listing);
    await this.db.transaction(async tx => {
      const changed = await tx.update(listings).set(row)
        .where(and(eq(listings.ownerId, ownerId), eq(listings.id, listing.id), eq(listings.updatedAt, expectedUpdatedAt))).returning({ id: listings.id });
      if (!changed.length) throw new ListingConflictError();
      await tx.delete(marketplaceListings).where(eq(marketplaceListings.listingId, listing.id));
      const { publications } = listingToRows(listing);
      if (publications.length) await tx.insert(marketplaceListings).values(publications);
    });
    return listing;
  }

  async setManualPost(ownerId: OwnerId, id: string, site: ManualSite, posted: boolean, version: string) {
    ownerIdSchema.parse(ownerId);
    manualSiteSchema.parse(site);
    await this.db.transaction(async tx => {
      // Serialize with edits, photo changes and deletes. On refusal the
      // transaction rolls back the version bump as well as any note change.
      const [listing] = await tx.update(listings).set({
        updatedAt: sql`greatest(clock_timestamp(), ${listings.updatedAt} + interval '1 millisecond')`,
      }).where(and(eq(listings.ownerId, ownerId), eq(listings.id, id), eq(listings.updatedAt, version)))
        .returning({ selected: listings.selectedPlatforms, status: listings.status, updatedAt: listings.updatedAt });
      if (!listing) throw new ListingConflictError();
      const notes = await tx.select().from(marketplaceListings).where(and(
        eq(marketplaceListings.listingId, id), eq(marketplaceListings.marketplace, site),
        sql`${marketplaceListings.id} like ${manualPostPrefix + "%"}`,
      ));
      if (posted) {
        if (!listing.selected.includes(site) || isClosedListing(listing.status) || notes.length) throw new ListingConflictError();
        await tx.insert(marketplaceListings).values({
          id: manualPostPrefix + crypto.randomUUID(), listingId: id, marketplace: site,
          status: "published", publishedAt: listing.updatedAt,
        });
      } else {
        // Never clear imported publication history or an external link.
        const [note] = notes;
        if (notes.length !== 1 || !isManualNote(marketplaceListingSchema.parse(publicationFromRow(note)))) throw new ListingConflictError();
        await tx.delete(marketplaceListings).where(eq(marketplaceListings.id, note.id));
      }
    });
  }

  async changeStatus(ownerId: OwnerId, id: string, status: Listing["status"], expectedUpdatedAt: string) {
    ownerIdSchema.parse(ownerId);
    // Never replace child rows or infer publication from a local status.
    const [updated] = await this.db.update(listings).set({
      status, updatedAt: sql`greatest(clock_timestamp(), ${listings.updatedAt} + interval '1 millisecond')`,
    }).where(and(eq(listings.ownerId, ownerId), eq(listings.id, id), eq(listings.updatedAt, expectedUpdatedAt)))
      .returning({ id: listings.id });
    if (!updated) throw new ListingConflictError();
  }

  async delete(ownerId: OwnerId, id: string, expectedUpdatedAt?: string) {
    ownerIdSchema.parse(ownerId);
    return this.db.transaction(async tx => {
      const current = await lockOwnedListing(tx, ownerId, id);
      if (expectedUpdatedAt !== undefined && new Date(current.updatedAt).toISOString() !== expectedUpdatedAt) {
        throw new ListingConflictError();
      }
      const images = await tx.select({ pathname: listingImages.pathname, providerRetainUntil: listingImages.providerRetainUntil }).from(listingImages).where(eq(listingImages.listingId, id));
      const pending = await tx.select({ pathname: schema.imageUploads.pathname }).from(schema.imageUploads).where(eq(schema.imageUploads.listingId, id));
      const paths = [...images, ...pending.map(image => ({ ...image, providerRetainUntil: null }))]
        .flatMap(image => image.pathname ? [{ pathname: image.pathname, providerRetainUntil: image.providerRetainUntil }] : []);
      await queueCleanup(tx, paths);
      const deleted = await tx.delete(listings).where(and(eq(listings.ownerId, ownerId), eq(listings.id, id))).returning({ id: listings.id });
      if (!deleted.length) throw new ListingUnavailableError();
      return immediateCleanupPaths(paths);
    });
  }

  async importListings(ownerId: OwnerId, values: Listing[]) {
    ownerIdSchema.parse(ownerId);
    // One transaction: collisions in related records cannot leave a partial import.
    const entries = values.map(value => ({ value, row: listingToRows(value).row }));
    return this.db.transaction(async tx => {
      let imported = 0;
      for (const { value, row } of entries) {
        const added = await tx.insert(listings).values({ ...row, ownerId }).onConflictDoNothing({ target: listings.id }).returning({ id: listings.id });
        if (!added.length) continue;
        await insertChildren(tx, value);
        imported += 1;
      }
      return { imported, skipped: values.length - imported };
    });
  }
}
