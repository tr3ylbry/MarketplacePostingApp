import { inspectListingWindow, type ListingWindow } from "./ebaySellerList";
import { z } from "zod";
import { checkExistingItem, offerReplyBody, type OfferPlan, type OfferReply } from "./ebayExistingOffer";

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

// Inventory reads do not cover listings made through other channels. Even
// two successful reads can never supply the simulator's listings="none".
export async function inspectOfferCompetition(
  plan: OfferPlan, read: Read, signal: AbortSignal,
  readSellerList?: (signal: AbortSignal) => Promise<OfferReply>,
): Promise<Observation> {
  const result: Observation = { item: "unknown", offers: "unknown", groups: "unknown", listings: "unknown", canCreate: false };
  const sku = plan.offer.sku;
  if (signal.aborted || sku !== plan.item.sku || !/^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/.test(sku)) return result;
  const path = base + "/offer?sku=" + sku;
  const bounded = AbortSignal.any([signal, AbortSignal.timeout(10_000)]);
  const deadline = performance.now() + 10_000;
  const expired = () => bounded.aborted || performance.now() >= deadline;
  try {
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
