import { inspectListingWindow, type ListingWindow } from "./ebaySellerList";
import { z } from "zod";
import { inventoryDigest } from "./ebayInventoryPersistence";
import type { InventoryBinding } from "./ebayInventoryDecisions";
import { selectableSku, checkExistingItem, exactItem, offerReplyBody, planForSku, type OfferPlan, type OfferReply, type SingleSellerOffers } from "./ebayExistingOffer";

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

function inventoryRows(reply: OfferReply) {
  const page = z.union([catalog, singleton]).parse(offerReplyBody(reply, 200));
  const rows = page.inventoryItems;
  if (rows.length !== page.total || new Set(rows.map(row => row.sku.toLowerCase())).size !== rows.length) throw Error();
  return rows;
}

// Only the selected seller's complete page can produce options. Keep the exact
// parsed digest, including optional fields, for the stricter confirmation.
export function selectionOptions(plan: OfferPlan, reply: OfferReply) {
  return inventoryRows(reply).flatMap(row => {
    if (!selectableSku(row.sku, plan.item.sku)) return [];
    const match = exactItem(planForSku(plan, row.sku)).safeParse(row);
    return match.success ? [{ sku: row.sku, digest: inventoryDigest(JSON.stringify(match.data)) }] : [];
  });
}

function checkSelection(plan: OfferPlan, reply: OfferReply, expected?: string) {
  const rows = inventoryRows(reply);
  // Catalog and detail independently satisfy the same closed, single-unit
  // schema. Optional allocation metadata can differ. Never relax write digests.
  const row = exactItem(plan).parse(rows.find(row => row.sku === plan.item.sku));
  if (expected !== undefined && inventoryDigest(JSON.stringify(row)) !== expected) throw Error();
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

type Target = Readonly<InventoryBinding>;
export interface AttestedSellerOffers extends Omit<SingleSellerOffers, "inspectCompetition"> {
  listInventory(target: Target, signal: AbortSignal): Promise<OfferReply>;
  readAllOffers(target: Target, sku: string, signal: AbortSignal): Promise<OfferReply>;
  readListingWindow(target: Target, signal: AbortSignal): Promise<OfferReply>;
}

// Simulation only. A clear window never changes the observation into proof
// of absence. The workflow must independently require both confirmations.
export async function checkAttestedSelection(
  provider: AttestedSellerOffers, target: Target, plan: OfferPlan, expected: string,
  signal: AbortSignal, authorize: () => Promise<void>,
) {
  const sku = plan.item.sku;
  const observed = await inspect(plan, (path, bounded) => {
    if (path === catalogPath) return provider.listInventory(target, bounded);
    if (path === base + "/inventory_item/" + sku) return provider.readItem(target, sku, bounded);
    if (path === base + "/offer?sku=" + sku) return provider.readAllOffers(target, sku, bounded);
    throw Error();
  }, signal, bounded => provider.readListingWindow(target, bounded), { selectedSku: sku, expected, authorize });
  if (observed.item !== "matched" || observed.groups !== "none-reported" ||
      observed.offers !== "none-reported" || observed.listingWindow !== "no-hit-in-window") throw Error();
}

async function inspect(
  draft: OfferPlan, read: Read, signal: AbortSignal,
  readSellerList: ((signal: AbortSignal) => Promise<OfferReply>) | undefined,
  selection?: { selectedSku: string; expected?: string; authorize?: () => Promise<void> },
): Promise<Observation> {
  const result: Observation = { item: "unknown", offers: "unknown", groups: "unknown", listings: "unknown", canCreate: false };
  if (signal.aborted || draft.item.sku !== draft.offer.sku) return result;
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  const deadline = performance.now() + 10_000;
  const expired = () => bounded.aborted || performance.now() >= deadline;
  async function guardedRead(send: (signal: AbortSignal) => Promise<OfferReply>) {
    if (expired()) throw Error();
    if (selection?.authorize) await selection.authorize();
    if (expired()) throw Error();
    const response = await send(bounded);
    if (expired()) throw Error();
    return response;
  }
  try {
    const plan = structuredClone(selection ? planForSku(draft, selection.selectedSku) : draft);
    const sku = plan.offer.sku;
    if (!/^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/.test(sku)) return result;
    const path = base + "/offer?sku=" + sku;
    if (selection) {
      const page = await guardedRead(s => read(catalogPath, s));
      checkSelection(plan, page, selection.expected);
    }
    const reply = await guardedRead(s => read(base + "/inventory_item/" + sku, s));
    const item = itemGroups.parse(offerReplyBody(reply, 200));
    if (item.sku !== sku) return result;
    if (item.groupIds || item.inventoryItemGroupKeys) return { ...result, groups: "present" };
    const digest = checkExistingItem(plan, reply);
    if (selection?.expected !== undefined && digest !== selection.expected) return result;
    result.item = "matched";
    result.groups = "none-reported";

    // Any competing offer suffices to stop. No need to traverse pages or
    // narrow by marketplace or format. Empty requires explicit zero coverage.
    const response = await guardedRead(s => read(path, s));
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
    if (!readSellerList) return result;
    const page = await guardedRead(readSellerList);
    const window = inspectListingWindow(page, sku);
    if (expired()) return result;
    result.listingWindow = window;
    if (window === "sku-hit") result.listings = "present";
  } catch { /* Preserve only the bounded facts observed before refusal. */ }
  return result;
}
