// @vitest-environment node
import "../test/offlinePrototypeGuards";
import { listingFixture } from "../test/fixtures";
import { planUnpublishedOffer } from "./ebayUnpublishedOffer";
import { planForSku } from "./ebayExistingOffer";
import { inspectOfferCompetition } from "./ebayOfferCompetition";

const planned = planUnpublishedOffer(listingFixture());
if (planned.issue !== null) throw Error();
const plan = planForSku(planned, "Blue_001");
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
