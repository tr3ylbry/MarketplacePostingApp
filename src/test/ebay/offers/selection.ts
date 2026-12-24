import "server-only";
import { sql } from "drizzle-orm";
import { ebaySession } from "../../../auth/ebaySession";
import { getDatabase } from "../../../infrastructure/db/client";
import { attestedSellerWorkflow } from "../../../application/ebayExistingOfferWorkflow";
import { singleSellerReview } from "../../../application/ebaySingleSellerReview";
import { DrizzleExistingOfferStore } from "../../../infrastructure/repositories/drizzleEbayExistingOffer";
import { testFingerprint } from "../fingerprint";
import { simulationDatabaseUrl, isolated } from "./database";

const json = (value: unknown, status = 200) => ({
  status, mime: "application/json", bytes: Buffer.from(JSON.stringify(value)),
});
const items = ["Blue_001", "Blue_002", "Blue_003", "Blue_004"].map(sku => ({
  sku, product: { title: "Studio chorus" }, availability: { shipToLocationAvailability: { quantity: 1 } },
}));
const emptyWindow = '<GetSellerListResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack>' +
  '<HasMoreItems>false</HasMoreItems><ReturnedItemCountActual>0</ReturnedItemCountActual>' +
  '<PaginationResult><TotalNumberOfEntries>0</TotalNumberOfEntries><TotalNumberOfPages>0</TotalNumberOfPages>' +
  '</PaginationResult></GetSellerListResponse>';

// Only test-runner pins can mount this review. Keep tickets in the test server
// across actions while checking the signed actor and fixture pin on every call.
const reviews = new Map<string, ReturnType<typeof singleSellerReview>>();
export async function selectionReview(id: string) {
  const name = new URL(simulationDatabaseUrl()).pathname.slice(1);
  const db = getDatabase();
  await isolated(db, name);
  const actor = await ebaySession();
  if (!actor) return null;
  const [pin] = (await db.execute(sql`
    SELECT seller FROM offer_test.selection_pin WHERE listing_id=${id} AND owner_id=${actor.owner}
  `)).rows;
  if (typeof pin?.seller !== "string") return null;
  const key = JSON.stringify([id, actor.owner, pin.seller]);
  const cached = reviews.get(key);
  if (cached) return cached;

  async function record(operation: "create" | "verify", value: string) {
    await db.execute(sql`INSERT INTO offer_test.selection_dispatch VALUES (${id}, ${operation}, ${value})`);
  }
  const flow = attestedSellerWorkflow(new DrizzleExistingOfferStore(db, testFingerprint), {
    listInventory: async () => json({ inventoryItems: items, total: items.length, size: 1 }),
    registration: async () => json({ sellerRegistrationCompleted: true }),
    programs: async () => json({ programs: [{ programType: "SELLING_POLICY_MANAGEMENT" }] }),
    readItem: async (_, sku) => json(items.find(item => item.sku === sku)),
    readAllOffers: async (_, sku) => {
      if (sku === "Blue_003") return json({ errors: [{ errorId: 25713 }] }, 404);
      if (sku === "Blue_001") return json({ total: 1, size: 1, offers: [{ sku, offerId: "101", status: "UNPUBLISHED" }] });
      return json({ total: 0, size: 0, offers: [] });
    },
    readListingWindow: async () => ({ status: 200, mime: "application/xml", bytes: Buffer.from(emptyWindow) }),
    createUnpublished: async (_, offer) => {
      await record("create", offer.sku);
      if (offer.sku === "Blue_004") throw new Error("Simulated lost response");
      return json({ offerId: "100" }, 201);
    },
    readOffer: async (_, offerId) => {
      await record("verify", offerId);
      return json({
        sku: "Blue_002", marketplaceId: "EBAY_US", format: "FIXED_PRICE", includeCatalogProductDetails: false,
        offerId, status: "UNPUBLISHED", hideBuyerDetails: false, listingDuration: "GTC",
        listingPolicies: { eBayPlusIfEligible: false }, tax: { applyTax: false }, pricingSummary: {},
      });
    },
  }, ebaySession, { ownerId: actor.owner, sellerKey: pin.seller, expectedPrior: 0 });
  const review = singleSellerReview(flow);
  reviews.set(key, review);
  return review;
}
