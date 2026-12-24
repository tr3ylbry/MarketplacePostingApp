import { XMLParser, XMLValidator } from "fast-xml-parser";
import { z } from "zod";
import type { OfferReply } from "./ebayExistingOffer";

const namespace = "urn:ebay:apis:eBLBaseComponents";
const key = z.string().regex(/^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/);
const count = z.string().regex(/^(?:0|[1-9][0-9]{0,8})$/).transform(Number);
const listing = z.strictObject({
  ItemID: z.string().regex(/^[1-9][0-9]{0,31}$/), SKU: key.optional(),
  Variations: z.strictObject({ Variation: z.array(z.strictObject({ SKU: key.optional() })).min(1).max(250) }).optional(),
});
const sellerList = z.strictObject({
  "@_xmlns": z.literal(namespace), Ack: z.literal("Success"),
  Timestamp: z.string().optional(), Version: z.string().optional(), Build: z.string().optional(),
  PageNumber: z.literal("1").optional(), ItemsPerPage: z.literal("50").optional(),
  HasMoreItems: z.enum(["true", "false"]), ReturnedItemCountActual: count,
  PaginationResult: z.strictObject({ TotalNumberOfEntries: count, TotalNumberOfPages: count }),
  ItemArray: z.union([z.literal(""), z.strictObject({ Item: z.array(listing).max(50) })]).optional(),
});

export type ListingWindow = "sku-hit" | "case-alias" | "unidentified" | "incomplete" | "no-hit-in-window" | "refused";

// Only simple text elements and one fixed root namespace. No declarations
// beyond the optional XML version, entities, mixed content or extra attributes.
function supported(xml: string) {
  if (/[&]|[^\t\n\r -~]/.test(xml)) return false;
  let depth = 0;
  let tags = 0;
  let roots = 0;
  for (const part of xml.split("<").slice(1)) {
    const end = part.indexOf(">");
    if (end < 0 || ++tags > 2000) return false;
    const tag = part.slice(0, end);
    if (depth === 0) {
      if (++roots > 1 || tag !== `GetSellerListResponse xmlns="${namespace}"`) return false;
      depth++;
    } else {
      if (!/^\/?[A-Za-z]+\/?$/.test(tag)) return false;
      if (tag.startsWith("/")) depth--;
      else if (!tag.endsWith("/") && ++depth > 8) return false;
    }
  }
  return roots === 1 && depth === 0 && XMLValidator.validate(xml) === true;
}

// This reports only what was observed in one seller listing window.
// A clear page never implies the absence of competing listings.
export function inspectListingWindow(reply: OfferReply, sku: string): ListingWindow {
  if (reply.status !== 200 || !/^(application|text)\/xml(?:;\s*charset=utf-8)?$/i.test(reply.mime) ||
      !(reply.bytes instanceof Uint8Array) || reply.bytes.length > 65536) return "refused";
  try {
    const xml = new TextDecoder("utf-8", { fatal: true }).decode(reply.bytes)
      .replace(/^<\?xml version="1\.0"(?: encoding="utf-8")?\?>/i, "");
    if (!supported(xml)) return "refused";
    const parsed: unknown = new XMLParser({ ignoreAttributes: false, parseTagValue: false, trimValues: false,
      processEntities: false, isArray: name => name === "Item" || name === "Variation" }).parse(xml);
    const data = z.strictObject({ GetSellerListResponse: sellerList }).parse(parsed).GetSellerListResponse;
    const rows = data.ItemArray ? data.ItemArray.Item : [];
    const skus = rows.flatMap(i => i.Variations ? [i.SKU, ...i.Variations.Variation.map(v => v.SKU)] : [i.SKU]);
    if (skus.includes(sku)) return "sku-hit";
    if (skus.some(s => s?.toLowerCase() === sku.toLowerCase())) return "case-alias";
    if (skus.includes(undefined)) return "unidentified";
    const totals = data.PaginationResult;
    if (rows.some(i => i.Variations) || new Set(rows.map(i => i.ItemID)).size !== rows.length ||
        data.HasMoreItems !== "false" || totals.TotalNumberOfEntries !== rows.length ||
        totals.TotalNumberOfPages !== (rows.length ? 1 : 0) || data.ReturnedItemCountActual !== rows.length) return "incomplete";
    return "no-hit-in-window";
  } catch {
    return "refused";
  }
}
