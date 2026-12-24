import { inspectListingWindow, type ListingWindow } from "./ebaySellerList";
import { z } from "zod";
import { checkExistingItem, exactItem, offerReplyBody, planForSku, type OfferPlan, type OfferReply } from "./ebayExistingOffer";

// One fixed seller context, supplied by the server. No transport, token,
// continuation URLs or write operation are available to this assessment.
type Read = (path: string, signal: AbortSignal) => Promise<OfferReply>;
type Observation = {
  item: "matched" | "unknown";
  offers: "present" | "none-reported" | "unknown";
  groups: "present" | "none-reported" | "unknown";
  listings: "present" | "unknown";
  listingWindow?: ListingWindow;
  canCreate: false;
};

const base = "/sell/inventory/v1";
const references = z.array(z.string().trim().min(1).max(200)).min(1).max(250);
const itemGroups = z.object({ sku: z.string(), groupIds: references.optional(), inventoryItemGroupKeys: references.optional() });

const catalogPath = base + "/inventory_item?limit=50&offset=0";
const catalogUrl = "https://api.sandbox.ebay.com" + base + "/inventory_item";
const catalog = z.strictObject({
  total: z.int().min(1).max(50), size: z.literal(1).optional(),
  offset: z.literal(0).optional(), limit: z.literal(50).optional(),
  href: z.enum([catalogUrl + "?limit=50&offset=0", catalogUrl + "?offset=0&limit=50",
    catalogUrl + "?limit=50"]).optional(),
  inventoryItems: z.array(z.looseObject({ sku: z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/) })).min(1).max(50),
});
// Never follow a page reference. Only an explicitly counted singleton may
// carry opaque metadata outside the fixed current-page spellings.
const singleton = catalog.extend({
  total: z.literal(1), size: z.literal(1), inventoryItems: catalog.shape.inventoryItems.length(1),
  href: z.string().min(1).max(2048).regex(/^[!-~]+$/),
});

function checkSelection(plan: OfferPlan, reply: OfferReply) {
  const page = z.union([catalog, singleton]).parse(offerReplyBody(reply, 200));
  const rows = page.inventoryItems;
  if (rows.length !== page.total || new Set(rows.map(row => row.sku.toLowerCase())).size !== rows.length) throw Error();
  // Catalog and detail independently satisfy the same closed, single-unit
  // schema. Optional allocation metadata can differ. Never relax write digests.
  exactItem(plan).parse(rows.find(row => row.sku === plan.item.sku));
}

// Inventory reads do not cover listings made through other channels. Even
// two successful reads can never supply the simulator's listings="none".
export async function inspectOfferCompetition(
  plan: OfferPlan, read: Read, signal: AbortSignal,
  readSellerList?: (signal: AbortSignal) => Promise<OfferReply>,
): Promise<Observation> {
  return inspect(plan, read, signal, readSellerList);
}

// The server supplies the original draft and a selection from that seller.
// Re-read the catalog under the same deadline before trusting a selection.
export function inspectSelectedCompetition(
  draft: OfferPlan, selectedSku: string, read: Read, signal: AbortSignal,
  readSellerList?: (signal: AbortSignal) => Promise<OfferReply>,
): Promise<Observation> {
  return inspect(draft, read, signal, readSellerList, { selectedSku });
}

async function inspect(
  draft: OfferPlan, read: Read, signal: AbortSignal,
  readSellerList: ((signal: AbortSignal) => Promise<OfferReply>) | undefined,
  selection?: { selectedSku: string },
): Promise<Observation> {
  const result: Observation = { item: "unknown", offers: "unknown", groups: "unknown", listings: "unknown", canCreate: false };
  if (signal.aborted || draft.item.sku !== draft.offer.sku) return result;
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  const deadline = performance.now() + 10_000;
  const expired = () => bounded.aborted || performance.now() >= deadline;
  try {
    const plan = structuredClone(selection ? planForSku(draft, selection.selectedSku) : draft);
    const sku = plan.offer.sku;
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/.test(sku)) return result;
    const path = base + "/offer?sku=" + sku;
    if (selection) {
      const page = await read(catalogPath, bounded);
      if (expired()) return result;
      checkSelection(plan, page);
      if (expired()) return result;
    }
    const reply = await read(base + "/inventory_item/" + sku, bounded);
    if (expired()) return result;
    const item = itemGroups.parse(offerReplyBody(reply, 200));
    if (item.sku !== sku) return result;
    if (item.groupIds || item.inventoryItemGroupKeys) return { ...result, groups: "present" };
    checkExistingItem(plan, reply);
    result.item = "matched";
    result.groups = "none-reported";

    // Any competing offer suffices to stop. No need to traverse pages or
    // narrow by marketplace or format. Empty requires explicit zero coverage.
    if (expired()) return result;
    const response = await read(path, bounded);
    if (expired()) return result;
    const raw = offerReplyBody(response, 200);
    const found = z.object({ offers: z.array(z.object({
      sku: z.literal(sku), offerId: z.string().regex(/^[1-9][0-9]{0,31}$/),
      status: z.enum(["UNPUBLISHED", "PUBLISHED"]),
      listing: z.object({ listingId: z.string().min(1).max(200) }).optional(),
    })).min(1).max(200) }).safeParse(raw);
    if (found.success) {
      const listed = found.data.offers.some(o => o.status === "PUBLISHED" || o.listing);
      return { ...result, offers: "present", listings: listed ? "present" : "unknown" };
    }
    z.strictObject({
      total: z.literal(0), offers: z.tuple([]), size: z.literal(0).optional(),
      limit: z.int().positive().max(200).optional(),
      href: z.literal("https://api.sandbox.ebay.com" + path).optional(),
    }).parse(raw);
    result.offers = "none-reported";
    if (!readSellerList || expired()) return result;
    const page = await readSellerList(bounded);
    if (expired()) return result;
    const window = inspectListingWindow(page, sku);
    if (expired()) return result;
    result.listingWindow = window;
    if (window === "sku-hit") result.listings = "present";
  } catch { /* Preserve only the bounded facts observed before refusal. */ }
  return result;
}
