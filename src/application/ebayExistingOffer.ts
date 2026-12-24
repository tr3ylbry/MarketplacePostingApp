import { z } from "zod";
import { parseCaptureJson } from "./ebayCaptureReport";
import { inventoryDigest, inventoryHash, inventoryId, type InventoryClaim, type InventoryClaimInput, type InventoryIntent, type InventoryEvidence } from "./ebayInventoryPersistence";
import { matchesUnpublishedOffer } from "./ebayOfferReadback";
import { singleUnitShipping } from "./ebaySingleUnitShipping";
import type { planUnpublishedOffer } from "./ebayUnpublishedOffer";
import type { InventoryBinding } from "./ebayInventoryDecisions";

export type OfferPlan = Extract<ReturnType<typeof planUnpublishedOffer>, { issue: null }>;
export type OfferActor = { owner: string; sessionId: string };
export type ItemLookup = { sku: string } | { candidates: readonly string[] };
export type OfferSnapshot = {
  unavailable: string[];
  binding: InventoryBinding; plan: OfferPlan; now: number; until: number;
  savedId: string | null; intent: string | null; predecessors: number | null;
};

export type Guard = { claim: InventoryClaim; phase: "preparing" | "fenced" | "verified"; digest: string };
export interface OfferStore {
  snapshot(actor: OfferActor, listingId: string, guard?: Guard, policy?: "exclusive" | "managed", lookup?: ItemLookup): Promise<OfferSnapshot>;
  time(): Promise<number>;
  inventory: {
    claimOffer(input: InventoryClaimInput, count: number, sku?: string): Promise<InventoryClaim>;
    claim(input: InventoryClaimInput): Promise<InventoryClaim>;
    recordIntent(claim: InventoryClaim, intent: InventoryIntent, context: InventoryClaimInput): Promise<InventoryClaim>;
    acknowledge(claim: InventoryClaim, record: InventoryEvidence): Promise<{ late: boolean; revision: number }>;
  };
}

// Distinguish the one offer POST from any item or media operation. The digest
// binds the independent revision or the distinct single-seller selection policy.
export const noOfferMedia = inventoryDigest("existing-item-offer-v1:no-media");
export function offerDigest(plan: OfferPlan, revision: string) {
  return inventoryDigest(JSON.stringify(["existing-item-offer-v1", plan.item, plan.offer, revision]));
}

export type OfferReply = { status: number; mime: string; bytes: Uint8Array };
const reference = z.string().regex(/^[1-9][0-9]{0,31}$/);
export const savedOfferId = (id: unknown) => reference.parse(id);
const clean = { warnings: z.tuple([]).optional() };
const created = z.strictObject({ offerId: reference, ...clean });
const empty = z.strictObject({ total: z.literal(0), offers: z.tuple([]), ...clean });
const link = z.strictObject({
  sellerKey: inventoryHash, sku: inventoryId, listingId: inventoryId,
  ownerId: inventoryId, revision: inventoryHash,
});

export function linkedRevision(snapshot: OfferSnapshot, evidence: unknown) {
  const pin = link.parse(evidence);
  const { binding, plan } = snapshot;
  if (pin.sellerKey !== binding.sellerKey || pin.ownerId !== binding.ownerId ||
      pin.listingId !== binding.listingId || pin.sku !== plan.item.sku) throw Error();
  return pin.revision;
}

export function offerReplyBody(reply: OfferReply, status: number) {
  if (reply.status !== status || !/^application\/json(?:;\s*charset=utf-8)?$/i.test(reply.mime) ||
      !(reply.bytes instanceof Uint8Array) || reply.bytes.length > 65_536) throw Error();
  return parseCaptureJson(reply.bytes, "safe-integers");
}

export function checkRegistration(reply: OfferReply) {
  z.strictObject({ ...clean, sellerRegistrationCompleted: z.literal(true),
    sellingLimit: z.strictObject({ quantity: z.int().positive() }).optional(),
  }).parse(offerReplyBody(reply, 200));
}

export function checkPrograms(reply: OfferReply) {
  const data = z.strictObject({ ...clean, programs: z.tuple([
    z.strictObject({ programType: z.literal("SELLING_POLICY_MANAGEMENT") }),
  ]) }).safeParse(offerReplyBody(reply, 200));
  if (!data.success) throw Error();
}

// Conservative local subset. Preserve case and never borrow another draft's
// generated namespace. No trimming, decoding or path interpretation.
export function selectableSku(sku: string, derived: string) {
  return typeof sku === "string" && (sku === derived || (/^[A-Za-z0-9][A-Za-z0-9_-]{0,49}$/.test(sku) && !/^mpa-ebay-/i.test(sku)));
}

export function planForSku(plan: OfferPlan, sku: string): OfferPlan {
  if (!selectableSku(sku, plan.item.sku)) throw Error();
  return { ...plan, item: { ...plan.item, sku }, offer: { ...plan.offer, sku } };
}

export function exactItem(plan: OfferPlan) {
  return z.strictObject({
    sku: z.literal(plan.item.sku), locale: z.enum(["en-US", "en_US"]).optional(),
    product: z.strictObject({ title: z.literal(plan.item.fields.product.title) }),
    availability: z.strictObject({ shipToLocationAvailability: singleUnitShipping }),
    ...clean,
  });
}

export function checkExistingItem(plan: OfferPlan, reply: OfferReply) {
  const item = exactItem(plan).parse(offerReplyBody(reply, 200));
  // Compare only the strictly parsed fields, including optional allocation
  // and locale. This is an observation, never a provider revision or link.
  return inventoryDigest(JSON.stringify(item));
}

// A bounded internal simulation contract, not a claim about eBay pagination.
// Never return unrelated inventory, partial pages or ambiguous SKU aliases.
export function matchingItems(plan: OfferPlan, seller: string, reply: OfferReply) {
  const page = z.strictObject({
    sellerKey: z.literal(seller), total: z.int().min(0).max(50),
    items: z.array(z.looseObject({ sku: z.string().min(1).max(50) })).max(50),
  }).parse(offerReplyBody(reply, 200));
  const keys = page.items.map(item => item.sku.toLowerCase());
  if (page.total !== keys.length || new Set(keys).size !== keys.length) throw Error();
  return page.items.flatMap(item => {
    if (!selectableSku(item.sku, plan.item.sku)) return [];
    const match = exactItem(planForSku(plan, item.sku)).safeParse(item);
    return match.success ? [{ sku: item.sku, digest: inventoryDigest(JSON.stringify(match.data)) }] : [];
  });
}

// Only explicit, complete emptiness. No inference from a 404 or filtered page.
export function checkNoOffers(reply: OfferReply) { empty.parse(offerReplyBody(reply, 200)); }
export function createdReference(reply: OfferReply) { return created.parse(offerReplyBody(reply, 201)).offerId; }
export function verifySavedOffer(plan: OfferPlan, id: string, reply: OfferReply) {
  return matchesUnpublishedOffer(plan, savedOfferId(id), offerReplyBody(reply, 200));
}

// Server-side boundary only. No ordinary eBay adapter satisfies this contract.
// The issuer must independently bind a managed item before review. Its atomic
// operation must also enforce unchanged item, no group/listing and no offers.
// A GET followed by an unconditional POST cannot implement this operation.
export interface ExistingItemOffers {
  managedLink(binding: Readonly<InventoryBinding>): Promise<unknown>;
  registration(binding: Readonly<InventoryBinding>, signal: AbortSignal): Promise<OfferReply>;
  programs(binding: Readonly<InventoryBinding>, signal: AbortSignal): Promise<OfferReply>;
  readItem(binding: Readonly<InventoryBinding>, sku: string, signal: AbortSignal): Promise<OfferReply>;
  readAllOffers(binding: Readonly<InventoryBinding>, sku: string, signal: AbortSignal): Promise<OfferReply>;
  createIfUnchanged(binding: Readonly<InventoryBinding>, revision: string, offer: OfferPlan["offer"], signal: AbortSignal): Promise<OfferReply>;
  readOffer(binding: Readonly<InventoryBinding>, id: string, signal: AbortSignal): Promise<OfferReply>;
}

// A distinct, non-atomic policy. No inventory writer, caller-selected SKU,
// managed link, or general-purpose offer writer is part of this boundary.
export interface SingleSellerOffers extends Pick<ExistingItemOffers, "registration" | "programs" | "readItem" | "readOffer"> {
  // The original derived-SKU simulation has no catalog. If supplied, any
  // failed or empty inventory read stops instead of trying a guessed SKU.
  listInventory?(binding: Readonly<InventoryBinding>, signal: AbortSignal): Promise<OfferReply>;
  inspectCompetition(binding: Readonly<InventoryBinding>, sku: string, signal: AbortSignal): Promise<{
    offers: OfferReply;
    groups: "none" | "present" | "unknown";
    listings: "none" | "present" | "unknown";
  }>;
  createUnpublished(binding: Readonly<InventoryBinding>, offer: OfferPlan["offer"], signal: AbortSignal): Promise<OfferReply>;
}
