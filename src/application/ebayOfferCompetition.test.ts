// @vitest-environment node
import "../test/offlinePrototypeGuards";
import { listingFixture } from "../test/fixtures";
import { planUnpublishedOffer } from "./ebayUnpublishedOffer";
import { planForSku } from "./ebayExistingOffer";
import { inspectOfferCompetition, inspectSelectedCompetition } from "./ebayOfferCompetition";

const planned = planUnpublishedOffer(listingFixture());
if (planned.issue !== null) throw Error();
const draft = planned;
const plan = planForSku(draft, "Blue_001");
const item = { sku: plan.item.sku, ...plan.item.fields };
const offer = { sku: item.sku, offerId: "345", status: "UNPUBLISHED" };
const empty = { total: 0, offers: [] };
const raw = (value: unknown, status = 200) => ({ status, mime: "application/json", bytes: Buffer.from(JSON.stringify(value)) });
const signal = new AbortController().signal;
const reader = (response: ReturnType<typeof raw>) => vi.fn().mockResolvedValueOnce(raw(item)).mockResolvedValueOnce(response);

it("reads only the exact item and unfiltered SKU and never infers absence across channels", async () => {
  const read = reader(raw({ ...empty, size: 0, limit: 25 }));
  expect(await inspectOfferCompetition(plan, read, signal)).toEqual({
    item: "matched", offers: "none-reported", groups: "none-reported", listings: "unknown", canCreate: false,
  });
  expect(read.mock.calls.map(call => call[0])).toEqual(["/sell/inventory/v1/inventory_item/Blue_001",
    "/sell/inventory/v1/offer?sku=Blue_001"]);
  expect(read.mock.calls[0][1]).toBe(read.mock.calls[1][1]);
});

it.each([{ ...offer }, { ...offer, status: "PUBLISHED" }, { ...offer, listing: { listingId: "1234" } }])(
  "stops on a competing offer even with another page %#", async other => {
    const read = reader(raw({ total: 2, offers: [other], next: "never-follow" }));
    const observation = await inspectOfferCompetition(plan, read, signal);
    expect(observation).toMatchObject({ offers: "present", canCreate: false,
      listings: other.status === "PUBLISHED" || "listing" in other ? "present" : "unknown" });
    expect(read).toHaveBeenCalledTimes(2);
    expect(JSON.stringify(observation)).not.toMatch(/Blue|345|never-follow/);
  });

it.each(["groupIds", "inventoryItemGroupKeys"])("stops before reading offers on %s", async key => {
  const read = vi.fn(async () => raw({ ...item, [key]: ["existing"] }));
  expect(await inspectOfferCompetition(plan, read, signal)).toMatchObject({ groups: "present", canCreate: false });
  expect(read).toHaveBeenCalledTimes(1);
});

it.each([{ sku: "Other" }, { inventoryItemGroupKeys: null }, { groupIds: [] }, { product: { title: "Changed" } }])(
  "refuses ambiguous items %#", async change => {
    const read = vi.fn(async () => raw({ ...item, ...change }));
    expect(await inspectOfferCompetition(plan, read, signal)).toMatchObject({ item: "unknown", groups: "unknown" });
    expect(read).toHaveBeenCalledTimes(1);
  });

it.each([raw({ errors: [{ errorId: 25713 }] }, 404), raw(empty, 500), raw({ offers: [] }),
  raw({ ...empty, next: "more" }), raw({ ...empty, prev: "previous" }), raw({ ...empty, size: 1 }),
  raw({ ...empty, href: "https://api.sandbox.ebay.com/sell/inventory/v1/offer?sku=Blue_001&format=AUCTION" }),
  raw({ ...empty, offers: [{ ...offer, sku: "other" }] }), raw({ ...empty, errors: [] }),
  { ...raw(empty), bytes: Buffer.from('{"total":1,"total":0,"offers":[]}') }])(
  "does not turn missing or partial coverage into an empty result %#", async reply => {
    const read = reader(reply);
    expect(await inspectOfferCompetition(plan, read, signal)).toMatchObject({ offers: "unknown", canCreate: false });
    expect(read).toHaveBeenCalledTimes(2);
  });

it("stops on cancellation and has no fallback", async () => {
  const stop = new AbortController();
  const read = vi.fn(async () => { stop.abort(); return raw(item); });
  expect((await inspectOfferCompetition(plan, read, stop.signal)).item).toBe("unknown");
  await inspectOfferCompetition(plan, read, stop.signal);
  expect(read).toHaveBeenCalledTimes(1);
});

const row = (fields: string) => `<Item><ItemID>12345</ItemID>${fields}</Item>`;
const page = (rows: string, n = rows ? 1 : 0) =>
  `<GetSellerListResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack>` +
  `<HasMoreItems>false</HasMoreItems><ReturnedItemCountActual>${n}</ReturnedItemCountActual>` +
  `<PaginationResult><TotalNumberOfEntries>${n}</TotalNumberOfEntries><TotalNumberOfPages>${n ? 1 : 0}</TotalNumberOfPages></PaginationResult>` +
  `<ItemArray>${rows}</ItemArray></GetSellerListResponse>`;
const xml = (body: string) => ({ status: 200, mime: "text/xml", bytes: Buffer.from(body) });
const hit = page(row("<SKU>Blue_001</SKU>"));

it.each([
  [hit, "sku-hit"],
  [page(row("<Variations><Variation><SKU>Blue_001</SKU></Variation></Variations>")), "sku-hit"],
  [page(row("<SKU>BLUE_001</SKU>")), "case-alias"],
  [page(row("")), "unidentified"],
  [page(row("<SKU>other</SKU>")), "no-hit-in-window"],
  [page(""), "no-hit-in-window"],
  [page("", 1), "incomplete"],
  [page("").replace("false", "true"), "incomplete"],
  [page(row("<SKU>X</SKU>").repeat(2), 2), "incomplete"],
  [page(row("<SKU>X</SKU><Variations><Variation><SKU>Y</SKU></Variation></Variations>")), "incomplete"],
])("limits independent listing observations to a single window %#", async (body, expected) => {
  const list = vi.fn(async (shared: AbortSignal) => {
    expect(shared.aborted).toBe(false);
    return xml(body);
  });
  const read = reader(raw(empty));
  const result = await inspectOfferCompetition(plan, read, signal, list);
  expect(result).toMatchObject({ listingWindow: expected, listings: expected === "sku-hit" ? "present" : "unknown",
    offers: "none-reported", canCreate: false });
  expect(JSON.stringify(result)).not.toMatch(/Blue|12345|other|SKU/);
  expect(list).toHaveBeenCalledTimes(1);
  expect(list.mock.calls[0][0]).toBe(read.mock.calls[0][1]);
});

it.each([
  xml(hit.replace("<Ack>", "<Errors>private</Errors><Ack>")), xml(hit.replace("Success", "Warning")),
  xml(hit.replace("<SKU>", "<SKU>X</SKU><SKU>")), xml(hit.replace("<SKU>", "private<SKU>")),
  xml(hit.replace("urn:ebay", "urn:other")), xml(hit + hit), xml(hit.slice(0, -1)),
  xml("<!DOCTYPE root>" + hit), xml(hit.replace("Blue", "&name;")), xml(hit.padEnd(65537)),
  xml(hit.replace("<SKU>", "<Nest>".repeat(9) + "<SKU>")), xml(hit + "<X/>".repeat(2000)),
  xml(page(row("<SKU>X</SKU>").repeat(51), 51)),
  { ...xml(hit), status: 500 }, { ...xml(hit), mime: "text/html" }, { ...xml(hit), bytes: Buffer.from([255]) },
])("refuses ambiguous seller evidence even alongside an apparent hit %#", async reply => {
  const list = vi.fn(async () => reply);
  const result = await inspectOfferCompetition(plan, reader(raw(empty)), signal, list);
  expect(result).toMatchObject({ listings: "unknown", listingWindow: "refused", canCreate: false });
  expect(JSON.stringify(result)).not.toMatch(/private|Blue|12345/);
  expect(list).toHaveBeenCalledTimes(1);
});

it("never requests another source after an Inventory stop", async () => {
  const list = vi.fn(async () => xml(hit));
  for (const response of [raw({ offers: [offer] }), raw({ errors: [{ errorId: 25713 }] }, 404), raw({ ...empty, next: "more" })]) {
    await inspectOfferCompetition(plan, reader(response), signal, list);
  }
  await inspectOfferCompetition(plan, async () => raw({ ...item, groupIds: ["X"] }), signal, list);
  expect(list).not.toHaveBeenCalled();
});

it.each(["cancel", "throw", "deadline"])("discards a late listing result without retry on %s", async mode => {
  const stop = new AbortController();
  const clock = vi.spyOn(performance, "now").mockReturnValue(1);
  const list = vi.fn(async () => {
    if (mode === "throw") throw Error("private");
    if (mode === "cancel") stop.abort();
    if (mode === "deadline") clock.mockReturnValue(10001);
    return xml(hit);
  });
  try {
    const result = await inspectOfferCompetition(plan, reader(raw(empty)), stop.signal, list);
    expect(result).toEqual({ item: "matched", groups: "none-reported", offers: "none-reported", listings: "unknown", canCreate: false });
    expect(list).toHaveBeenCalledTimes(1);
  } finally { clock.mockRestore(); }
});

const catalogRow = { ...item, locale: "en_US", warnings: [] };
const catalog = { total: 1, size: 1, inventoryItems: [catalogRow], href: "opaque-do-not-follow" };
const allocated = { ...item, availability: { shipToLocationAvailability: {
  quantity: 1, allocationByFormat: { fixedPrice: 1, auction: 0 }, availabilityDistributions: [],
} } };
const inspectSelection = (read: Parameters<typeof inspectSelectedCompetition>[2], sku = item.sku) =>
  inspectSelectedCompetition(draft, sku, read, signal);

it.each([
  catalog,
  { total: 2, size: 1, inventoryItems: [{ sku: "Other" }, catalogRow] },
])("blocks a duplicate after separate catalog and detail checks %#", async body => {
  const read = vi.fn().mockResolvedValueOnce(raw(body)).mockResolvedValueOnce(raw(allocated))
    .mockResolvedValueOnce(raw({ total: 1, size: 1, offers: [offer], href: "private" }));
  const result = await inspectSelection(read);
  expect(result).toEqual({ item: "matched", groups: "none-reported", offers: "present", listings: "unknown", canCreate: false });
  expect(read.mock.calls.map(call => call[0])).toEqual(["/sell/inventory/v1/inventory_item?limit=50&offset=0",
    "/sell/inventory/v1/inventory_item/Blue_001", "/sell/inventory/v1/offer?sku=Blue_001"]);
  expect(new Set(read.mock.calls.map(call => call[1])).size).toBe(1);
});

it.each([
  { total: 0 }, { size: 2 }, { total: 2 }, { offset: 1 }, { limit: 25 }, { next: "x" },
  { href: "x\ny" }, { href: "x".repeat(2049) }, { size: undefined },
  { total: 2, inventoryItems: [item, { sku: "Other" }] },
  { total: 2, href: undefined, inventoryItems: [item, { sku: "blue_001" }] },
  { inventoryItems: [{ ...item, sku: "blue_001" }] }, { inventoryItems: [{ ...item, product: { title: "different" } }] },
  { inventoryItems: [{ ...item, groupIds: ["group"] }] }, { inventoryItems: [{ ...item, warnings: [{}] }] },
  { inventoryItems: [{ ...item, availability: { shipToLocationAvailability: { quantity: 2 } } }] },
])("refuses an ambiguous catalog before any detail read %#", async change => {
  const read = vi.fn(async () => raw({ ...catalog, ...change }));
  expect(await inspectSelection(read)).toMatchObject({ item: "unknown", offers: "unknown", canCreate: false });
  expect(read).toHaveBeenCalledTimes(1);
});

it.each(["../x", "MPA-EBAY-other", ""])("rejects an invalid selection before reads %#", async sku => {
  const read = vi.fn();
  expect((await inspectSelection(read, sku)).canCreate).toBe(false);
  expect(read).not.toHaveBeenCalled();
});

it.each([{ sku: "other" }, { product: { title: "other" } }, { locale: "fr_FR" },
  { availability: { shipToLocationAvailability: { quantity: 1, allocationByFormat: { fixedPrice: 0, auction: 1 } } } },
])("independently checks the detail response before reading offers %#", async change => {
  const read = vi.fn().mockResolvedValueOnce(raw(catalog)).mockResolvedValueOnce(raw({ ...allocated, ...change }));
  expect(await inspectSelection(read)).toMatchObject({ item: "unknown", offers: "unknown", canCreate: false });
  expect(read).toHaveBeenCalledTimes(2);
});

it("stops after cancellation during catalog read", async () => {
  const controller = new AbortController();
  const read = vi.fn(async () => { controller.abort(); return raw(catalog); });
  const result = await inspectSelectedCompetition(draft, item.sku, read, controller.signal);
  expect(result).toMatchObject({ item: "unknown", canCreate: false });
  expect(read).toHaveBeenCalledTimes(1);
});

it("does not infer permission when the selected item has no reported offer", async () => {
  const read = vi.fn().mockResolvedValueOnce(raw(catalog)).mockResolvedValueOnce(raw(allocated))
    .mockResolvedValueOnce(raw(empty));
  const list = vi.fn(async () => xml(hit));
  const result = await inspectSelectedCompetition(draft, item.sku, read, signal, list);
  expect(result).toEqual({ item: "matched", listings: "present", listingWindow: "sku-hit",
    offers: "none-reported", groups: "none-reported", canCreate: false });
  expect(list).toHaveBeenCalledWith(read.mock.calls[0][1]);
});

it("keeps the original product binding across the catalog wait", async () => {
  const product = { ...draft.item.fields.product };
  const mutable = { ...draft, item: { ...draft.item, fields: { ...draft.item.fields, product } } };
  const read = vi.fn(async () => {
    product.title = "Different";
    return raw({ ...catalog, inventoryItems: [{ ...item, product: { title: "Different" } }] });
  });
  expect(await inspectSelectedCompetition(mutable, item.sku, read, signal)).toMatchObject({ item: "unknown", canCreate: false });
  expect(read).toHaveBeenCalledTimes(1);
});
