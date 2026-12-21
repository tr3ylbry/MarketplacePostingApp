import { z } from "zod";
import { XMLParser } from "fast-xml-parser";
import { parseTradingIdentity } from "../../src/infrastructure/ebay/ebayClient";
import { parseCaptureJson } from "../../src/application/ebayCaptureReport";
import { EBAY_SCOPES, sameEbayScopes, type EbayConfig } from "../../src/application/ebayConnection";
import { planUnpublishedOffer } from "../../src/application/ebayUnpublishedOffer";
import { inventoryDigest } from "../../src/application/ebayInventoryPersistence";

export const title = "TEST ONLY - Blue Practice Metronome";
export const scopes = Object.freeze([...EBAY_SCOPES, EBAY_SCOPES[0] + "/sell.account.readonly", EBAY_SCOPES[0] + "/sell.inventory"]);
export const slots = ["exchange","identity","registration","enrollment","empty","item","item-read","offer","offer-read"] as const;
export type Slot = typeof slots[number];
export function draft(id: string, version: string) {
  const plan = planUnpublishedOffer({ id: z.uuidv4().parse(id), updatedAt: z.iso.datetime().parse(version),
    title, status: "draft", marketplaceListings: [] });
  if (plan.issue !== null) throw Error();
  return plan;
}
export type Draft = ReturnType<typeof draft>;
export type Call = { method: "GET" | "PUT" | "POST"; path: string; headers: Record<string,string>; body?: string };
export type Reply = { status: number; mime: string; bytes: Uint8Array };
export type Grant = { access: string; expires: number; grantHash: string };
const id = z.string().regex(/^[1-9][0-9]{0,31}$/);
const inventory = "/sell/inventory/v1/";
const account = "/sell/account/v1/";
const getUser = '<?xml version="1.0" encoding="utf-8"?><GetUserRequest xmlns="urn:ebay:apis:eBLBaseComponents"><OutputSelector>User.EIASToken</OutputSelector><OutputSelector>User.UserID</OutputSelector></GetUserRequest>';

export function requestFor(slot: Slot, config: EbayConfig, plan: Draft, code: string, grant?: Grant, reference?: string): Call {
  if (slot === "exchange") {
    if (!code || code.length > 4096 || /[\s\x7f]/.test(code)) throw Error();
    return { method: "POST", path: "/identity/v1/oauth2/token",
      headers: { Authorization: "Basic " + Buffer.from(config.clientId + ":" + config.clientSecret).toString("base64"),
        "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({ grant_type: "authorization_code", code, redirect_uri: config.ruName }).toString() };
  }
  if (!grant) throw Error();
  if (slot === "identity") return { method: "POST", path: "/ws/api.dll", body: getUser,
    headers: { "Content-Type": "text/xml", "X-EBAY-API-CALL-NAME": "GetUser", "X-EBAY-API-SITEID": "0",
      "X-EBAY-API-COMPATIBILITY-LEVEL": "1489", "X-EBAY-API-IAF-TOKEN": grant.access } };
  const headers = { Authorization: "Bearer " + grant.access };
  const json = { ...headers, "Content-Type": "application/json", "Content-Language": "en-US" };
  const item = inventory + "inventory_item/" + plan.item.sku;
  switch (slot) {
    case "registration": return { method: "GET", path: account + "privilege", headers };
    case "enrollment": return { method: "GET", path: account + "program/get_opted_in_programs", headers };
    case "empty": return { method: "GET", path: inventory + "inventory_item?limit=1&offset=0", headers };
    case "item": return { method: "PUT", path: item, headers: json, body: JSON.stringify(plan.item.fields) };
    case "item-read": return { method: "GET", path: item, headers };
    case "offer": return { method: "POST", path: inventory + "offer", headers: json, body: JSON.stringify(plan.offer) };
    case "offer-read": return { method: "GET", path: inventory + "offer/" + id.parse(reference), headers };
  }
}

const clean = { warnings: z.array(z.never()).optional(), errors: z.never().optional(), error: z.never().optional() };
const token = z.strictObject({
  access_token: z.string().regex(/^[!-~]{1,8192}$/), token_type: z.enum(["Bearer","bearer","User Access Token"]),
  expires_in: z.int().positive().max(86400), scope: z.string().min(1).max(4000).optional(),
  refresh_token: z.string().min(1).optional(), refresh_token_expires_in: z.int().positive().optional(),
});
export type SellerPins = Readonly<{ sellerPin: string; stablePin: string }>;

// Only the fixed Sandbox prefix has two observed spellings. A matching
// registration name alone cannot identify the preverified account.
function matchesSeller(label: string, sellerId: string, pins: SellerPins) {
  const prefix = "TESTUSER_";
  if (!label.startsWith(prefix) && !label.startsWith("testuser_")) return false;
  const suffix = label.slice(prefix.length);
  return suffix.length > 0 && inventoryDigest(prefix + suffix) === pins.sellerPin &&
    sellerId === pins.stablePin;
}

export type Evidence = { grant?: Grant; seller?: string; reference?: string };

// This intentionally accepts a narrow experiment profile. No normalization of
// unknown item fields, redirects, catalog additions or missing offer status.
export function accept(slot: Slot, reply: Reply, plan: Draft, started: number, pins: SellerPins, reference?: string): Evidence {
  const { bytes, status, mime } = reply;
  if (slot === "item" && status === 204 && !bytes.length) return {};
  if (status !== (slot === "offer" ? 201 : 200) || bytes.length > 65536) throw Error();
  if (slot === "identity") {
    if (!/^(text|application)\/xml(?:;\s*charset=utf-8)?$/i.test(mime)) throw Error();
    const xml = new TextDecoder("utf8", { fatal: true }).decode(bytes);
    const identity = parseTradingIdentity(xml);
    const result = new XMLParser({ parseTagValue: false, processEntities: false, trimValues: false }).parse(xml).GetUserResponse;
    if (result.Ack !== "Success" || result.Errors !== undefined ||
        result.User.UserID !== identity.label || !matchesSeller(identity.label, identity.sellerId, pins)) throw Error();
    return { seller: identity.sellerId };
  }
  if (!/^application\/json(?:;\s*charset=utf-8)?$/i.test(mime)) throw Error();
  const data = parseCaptureJson(bytes);
  switch (slot) {
    case "exchange": {
      const t = token.parse(data);
      // As in the existing authorization flow, omission retains exactly the
      // requested grant. An explicit difference is always fatal.
      if (t.scope !== undefined && !sameEbayScopes(t.scope.split(/\s+/), scopes)) throw Error();
      return { grant: { access: t.access_token, expires: started + t.expires_in * 1000,
        grantHash: inventoryDigest(JSON.stringify(scopes)) } };
    }
    case "registration":
      z.object({ ...clean, sellerRegistrationCompleted: z.literal(true),
        sellingLimit: z.object({ quantity: z.int().positive().optional() }).optional() }).parse(data);
      break;
    case "enrollment": {
      const result = z.object({ ...clean, programs: z.array(z.object({ programType: z.string().min(1).max(100) })).max(100) }).parse(data);
      if (result.programs.filter(p => p.programType === "SELLING_POLICY_MANAGEMENT").length !== 1) throw Error();
      break;
    }
    case "empty":
      z.strictObject({ ...clean, total: z.literal(0), inventoryItems: z.array(z.never()).optional(),
        size: z.literal(0).optional(), limit: z.literal(1).optional(), offset: z.literal(0).optional(),
        href: z.string().max(2048).optional() }).parse(data);
      break;
    case "item":
      z.strictObject({ warnings: z.array(z.never()).optional() }).parse(data);
      break;
    case "item-read":
      z.strictObject({ ...clean, sku: z.literal(plan.item.sku), locale: z.enum(["en_US","en-US"]).optional(),
        product: z.strictObject({ title: z.literal(title) }), availability: z.strictObject({
          shipToLocationAvailability: z.strictObject({ quantity: z.literal(1) }) }) }).parse(data);
      break;
    case "offer":
      return { reference: z.strictObject({ ...clean, offerId: id }).parse(data).offerId };
    case "offer-read":
      z.strictObject({ ...clean, offerId: z.literal(id.parse(reference)), status: z.literal("UNPUBLISHED"),
        sku: z.literal(plan.offer.sku), format: z.literal("FIXED_PRICE"), marketplaceId: z.literal("EBAY_US"),
        includeCatalogProductDetails: z.literal(false).optional() }).parse(data);
      break;
  }
  return {};
}
