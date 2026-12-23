// @vitest-environment node
import "./offlinePrototypeGuards";
import { accept, draft, requestFor, scopes, slots, type Slot } from "../../scripts/offer-probe/contract";
import { inventoryDigest } from "../application/ebayInventoryPersistence";
import { parseCaptureJson } from "../application/ebayCaptureReport";

const seller = "TESTUSER_example";
const pins = { sellerPin: inventoryDigest(seller), stablePin: inventoryDigest("ebay-sandbox-eias-v1\0synthetic-stable-identity") };
const plan = draft(crypto.randomUUID(), new Date().toISOString());
const config = { origin: "https://127.0.0.1:3000", clientId: "synthetic", clientSecret: "fiction", ruName: "synthetic-only", fingerprint: "fake" };
const approval = { access: "opaque", grantHash: "synthetic", expires: Date.now()+300000 };
const item = { sku: plan.item.sku, ...plan.item.fields };
const offer = { ...plan.offer, offerId: "123", status: "UNPUBLISHED" };
const tokens = { token_type: "Bearer", access_token: "synthetic", expires_in: 7200 };
const programs = [{ programType: "SELLING_POLICY_MANAGEMENT" }];
function read(slot: Slot, data: unknown, status = slot === "offer" ? 201 : 200) {
  return accept(slot, { status, mime: "application/json", bytes: Buffer.from(JSON.stringify(data)) }, plan, Date.now(), pins, "123");
}

function identify(name: string, stable = "synthetic-stable-identity", expected = pins) {
  const xml = `<GetUserResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack><User><UserID>${name}</UserID><EIASToken>${stable}</EIASToken></User></GetUserResponse>`;
  return accept("identity", { status: 200, mime: "text/xml", bytes: Buffer.from(xml) }, plan, 0, expected);
}

it.each(["TESTUSER_example", "testuser_example"])("requires both pins for %s", name => {
  expect(identify(name)).toEqual({ seller: pins.stablePin });
  expect(() => identify(name, "synthetic-stable-Identity")).toThrow();
  expect(() => identify(name, "")).toThrow();
});

it.each(["testuser_Example", "TestUser_example", "TESTuser_example", "example", "testuser_other",
  "testuser_example ", " TESTUSER_example", "testuser_examplex", "testuser_ｅxample"])(
  "rejects a changed prefix or suffix %s", name => expect(() => identify(name)).toThrow());

it("rejects a bare prefix even with a corresponding registration pin", () => {
  expect(() => identify("testuser_", undefined, { ...pins, sellerPin: inventoryDigest("TESTUSER_") })).toThrow();
});

it("builds only the nine fixed requests with the exact two sparse resource writes", () => {
  const calls = slots.map(key => requestFor(key, config, plan, "code", approval, "123"));
  expect(calls.map(c=>c.method+" "+c.path)).toEqual([
    "POST /identity/v1/oauth2/token","POST /ws/api.dll","GET /sell/account/v1/privilege",
    "GET /sell/account/v1/program/get_opted_in_programs","GET /sell/inventory/v1/inventory_item?limit=1&offset=0",
    "PUT /sell/inventory/v1/inventory_item/"+item.sku,"GET /sell/inventory/v1/inventory_item/"+item.sku,
    "POST /sell/inventory/v1/offer","GET /sell/inventory/v1/offer/123",
  ]);
  expect(JSON.parse(calls[5].body!)).toEqual({ product: { title: "TEST ONLY - Blue Practice Metronome" },
    availability: { shipToLocationAvailability: { quantity: 1 } } });
  expect(JSON.parse(calls[7].body!)).toEqual({ sku: item.sku, marketplaceId: "EBAY_US", format: "FIXED_PRICE", includeCatalogProductDetails: false });
  expect(calls[7].headers["Content-Language"]).toBe("en-US");
  expect(calls.slice(2).every(c => c.headers.Authorization === "Bearer opaque")).toBe(true);
  expect(plan).toMatchObject({ canCreateOffer: false, canStage: false, canPublish: false, canDelete: false });
});

it("accepts bounded positive evidence and treats omitted scope as requested", () => {
  expect(read("exchange",tokens).grant?.grantHash).toBe(read("exchange",{...tokens, scope: scopes.join(" ")}).grant?.grantHash);
  expect(read("enrollment",{ programs })).toEqual({});
  expect(read("empty",{total:0,inventoryItems:[],size:0,limit:1})).toEqual({});
  expect(read("item",{ warnings: [] })).toEqual({});
  expect(read("item-read",item)).toEqual({});
  expect(read("offer",{offerId:"123"})).toEqual({reference:"123"});
  expect(read("offer-read",offer)).toEqual({});
});

it.each<[Slot,unknown]>([
  ["exchange",{...tokens,scope:scopes[0]}],["exchange",{...tokens,scope:scopes.join(" ")+" extra"}],
  ["registration",{sellerRegistrationCompleted:false}],["registration",{sellerRegistrationCompleted:true,sellingLimit:{quantity:0}}],
  ["enrollment",{programs:[]}],["enrollment",{programs:programs.concat(programs)}],
  ["empty",{}],["empty",{total:"0"}],["empty",{total:1}],["empty",{total:0,next:"opaque"}],["empty",{total:0,inventoryItems:[{}]}],
  ["item",{warnings:[{}]}],["item-read",{...item,sku:"wrong"}],["item-read",{...item,inventoryItemGroupKeys:["group"]}],
  ["item-read",{...item,product:{...item.product,imageUrls:[]}}],["item-read",{...item,availability:{shipToLocationAvailability:{quantity:0}}}],
  ["offer",{offerId:"123/../publish"}],["offer",{offerId:"123",warnings:[{}]}],["offer",{}],
  ["offer-read",{...offer,offerId:"124"}],["offer-read",{...offer,status:"PUBLISHED"}],["offer-read",{...offer,listing:{}}],
  ["offer-read",{...offer,sku:"other"}],["offer-read",{...offer,format:"AUCTION"}],["offer-read",{...offer,marketplaceId:"EBAY_GB"}],
])("rejects incomplete, unsafe or contradictory %s evidence", (slot, value) => expect(() => read(slot, value)).toThrow());

it.each([301,302,307,308,400,404,409,429,500])("never interprets HTTP %i as absence", status => {
  expect(() => read("empty",{total:0},status)).toThrow();
});
it.each(['{"total":1,"total":0}', '{"total":0}'+" ".repeat(65536), '{"total":'])("rejects malformed or excessive data %#", body => {
  expect(() => accept("empty",{status:200,mime:"application/json",bytes:Buffer.from(body)},plan,0,pins)).toThrow();
});
it.each(["..","1/2","1#x","1?x","0","-1","",undefined])("cannot build a read from a malformed or missing ID", value => {
  expect(() => requestFor("offer-read",config,plan,"",approval,value)).toThrow();
});

const allocation = { auction: 0, fixedPrice: 1 };
const allocated = { quantity: 1, allocationByFormat: allocation };
const withShipping = (ship: unknown) => ({ ...item, availability: { shipToLocationAvailability: ship } });

it.each(["1.00000000000000001", "1e0", "1.0"])("requires integer spelling for item counts only (%s)", literal => {
  const bytes = Buffer.from(JSON.stringify(item).replace('"quantity":1', '"quantity":' + literal));
  expect(parseCaptureJson(bytes)).toEqual(item);
  expect(() => accept("item-read", { status: 200, mime: "application/json", bytes }, plan, 0, pins)).toThrow();
});

it.each([
  allocated,
  { quantity: 1, availabilityDistributions: [] },
  { ...allocated, availabilityDistributions: [] },
])("accepts only consistent one-unit shipping metadata %#", shipping => {
  expect(read("item-read", withShipping(shipping))).toEqual({});
});

it.each([
  { ...allocated, quantity: 0 }, { ...allocated, quantity: 2 }, { ...allocated, quantity: "1" },
  { allocationByFormat: allocation }, { ...allocated, unexpected: 1 },
  ...[null, [], {}, { auction: 0 }, { fixedPrice: 1 }, { auction: 1, fixedPrice: 0 },
    { auction: 1, fixedPrice: 1 }, { auction: 0, fixedPrice: 0 }, { auction: 0, fixedPrice: 2 },
    { auction: 0, fixedPrice: "1" }, { auction: "0", fixedPrice: 1 }, { auction: 0.5, fixedPrice: 1 },
    { auction: -1, fixedPrice: 2 }, { ...allocation, unknown: 1 },
  ].map(allocationByFormat => ({ quantity: 1, allocationByFormat })),
  ...[null, {}, [null], [{}], [{ merchantLocationKey: "synthetic", quantity: 1 }]]
    .map(availabilityDistributions => ({ ...allocated, availabilityDistributions })),
])("refuses incomplete, conflicting or location-specific shipping %#", shipping => {
  expect(() => read("item-read", withShipping(shipping))).toThrow();
});

it.each([
  { ...withShipping(allocated), sku: "other" },
  { ...withShipping(allocated), product: { title: "other" } },
  { ...withShipping(allocated), product: { ...item.product, imageUrls: [] } },
  { ...withShipping(allocated), warnings: [{}] },
  { ...withShipping(allocated), locale: "de_DE" },
  { ...withShipping(allocated), availability: { ...withShipping(allocated).availability, pickupAtLocationAvailability: [] } },
])("keeps non-shipping checks strict with valid allocation %#", data => {
  expect(() => read("item-read", data)).toThrow();
});

it.each([
  '"auction":1e-400', '"auction":0,"\\u0061uction":0', '"auction":0,"__proto__":{}',
  '"auction":0,"fixedPrice":0', '"auction":0,"extra":0',
])("rejects ambiguous wire allocation %#", fragment => {
  const bytes = Buffer.from(JSON.stringify(withShipping(allocated)).replace('"auction":0', fragment));
  expect(() => accept("item-read", { status: 200, mime: "application/json", bytes }, plan, 0, pins)).toThrow();
});

const expanded = {
  ...offer, hideBuyerDetails: false, listingDuration: "GTC", pricingSummary: {}, listingPolicies: {},
};
const explicit = {
  ...expanded, listingPolicies: { eBayPlusIfEligible: false }, tax: { applyTax: false },
};

it.each([expanded, explicit, { ...explicit, warnings: [] }])("accepts a complete unpublished readback only %#", data => {
  expect(read("offer-read", data)).toEqual({});
  expect(() => read("offer-read", data, 201)).toThrow();
  expect(() => read("offer", data)).toThrow();
  expect(JSON.parse(requestFor("offer", config, plan, "", approval).body!)).toEqual(plan.offer);
});

it.each([
  { offerId: "0123" }, { offerId: 123 }, { offerId: "124" }, { sku: "different" },
  { format: "AUCTION" }, { marketplaceId: "EBAY_CA" }, { status: "PUBLISHED" },
  { status: undefined }, { status: "unpublished" }, { listing: null }, { listingId: null },
  { listingStartDate: "future" }, { errors: [] }, { warnings: [{}] }, { error: null },
  { listingDuration: undefined }, { listingDuration: "DAYS_7" }, { includeCatalogProductDetails: undefined },
  { includeCatalogProductDetails: true }, { hideBuyerDetails: true }, { hideBuyerDetails: undefined },
  { pricingSummary: undefined }, { pricingSummary: { price: { value: "0" } } },
  { tax: undefined }, { tax: null }, { tax: {} }, { tax: [] }, { tax: { applyTax: true } },
  { tax: { applyTax: 0 } }, { tax: { applyTax: "false" } }, { tax: { applyTax: false, vatPercentage: 0 } },
  { tax: { applyTax: false, thirdPartyTaxCategory: "" } }, { tax: { applyTax: false, unknown: false } },
  { listingPolicies: undefined }, { listingPolicies: {} }, { listingPolicies: null },
  { listingPolicies: { eBayPlusIfEligible: 0 } }, { listingPolicies: { eBayPlusIfEligible: true } },
  { listingPolicies: { ...explicit.listingPolicies, paymentPolicyId: "private" } },
  { listingPolicies: { ...explicit.listingPolicies, bestOfferTerms: {} } }, { extra: {} },
])("refuses conflicting, partial or unrecognized offer data %#", change => {
  expect(() => read("offer-read", { ...explicit, ...change })).toThrow();
});

it.each([
  '"applyTax":true,"\\u0061pplyTax":false', '"applyTax":false,"__proto__":{}',
  '"applyTax":false,"listingId":null', '"applyTax":false,"constructor":false',
])("refuses ambiguous tax evidence before accepting the offer %#", fragment => {
  const bytes = Buffer.from(JSON.stringify(explicit).replace('"applyTax":false', fragment));
  expect(() => accept("offer-read", { status: 200, mime: "application/json", bytes }, plan, 0, pins, "123")).toThrow();
});
