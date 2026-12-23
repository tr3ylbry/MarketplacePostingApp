// @vitest-environment node
import "../test/offlinePrototypeGuards";
import { compareFakeUnpublishedOffer } from "../test/ebay/unpublishedOfferObservation";
import { listingFixture } from "../test/fixtures";
import { imagesFromNames } from "../domain/listingImage";
import { createMarketplaceListing } from "../domain/marketplaceListing";
import { ebaySku } from "./ebayPreparationMapping";
import { planUnpublishedOffer } from "./ebayUnpublishedOffer";

const disabled = { canStage: false, canCreateOffer: false, canPublish: false, canDelete: false };

it("plans a minimal item and a separate fixed-price offer without photos, catalog matching or publish authority", () => {
  const listing = listingFixture({ acquisitionCost: { amount: 55, currency: "USD" } });
  listing.marketplaceDetails.craigslistPhoneNumber = "private";
  const sku = ebaySku(listing.id);
  expect(planUnpublishedOffer(listing)).toEqual({
    ...disabled, environment: "sandbox", listingVersion: listing.updatedAt, issue: null,
    item: { sku, fields: { product: { title: listing.title }, availability: { shipToLocationAvailability: { quantity: 1 } } } },
    offer: { sku, marketplaceId: "EBAY_US", format: "FIXED_PRICE", includeCatalogProductDetails: false },
  });
});

it("excludes photo records and other marketplace details from both steps", () => {
  const listing = listingFixture(), expected = planUnpublishedOffer(listing);
  listing.images = imagesFromNames(listing.id, ["private-file.png"]);
  listing.marketplaceListings.push({ ...createMarketplaceListing(listing.id, "reverb"), externalListingId: "hidden" });
  expect(planUnpublishedOffer(listing)).toEqual(expected);
});

it("reflects a saved edit without changing the SKU or a prior snapshot", () => {
  const listing = listingFixture(), initial = planUnpublishedOffer(listing);
  const title = "a".repeat(80), updatedAt = new Date(Date.parse(listing.updatedAt) + 1000).toISOString();
  expect(planUnpublishedOffer({ ...listing, title, updatedAt })).toMatchObject({
    listingVersion: updatedAt, item: { sku: ebaySku(listing.id), fields: { product: { title } } },
  });
  expect(initial).toEqual(planUnpublishedOffer(listing));
});

it.each(["active", "sold", "archived"] as const)("refuses a new plan for %s listings", status => {
  const listing = listingFixture();
  expect(planUnpublishedOffer({ ...listing, status })).toEqual({
    ...disabled, environment: "sandbox", listingVersion: listing.updatedAt, issue: "not-draft",
  });
});

it("does not infer absence from a local eBay record with no external ID", () => {
  const listing = listingFixture();
  listing.marketplaceListings.push(createMarketplaceListing(listing.id, "ebay"));
  const plan = planUnpublishedOffer(listing);
  expect(plan).toMatchObject({ ...disabled, issue: "existing-record" });
  expect(plan).not.toHaveProperty("offer");
});

it.each([" ", "x".repeat(81)])("does not silently truncate or substitute a title", title => {
  const plan = planUnpublishedOffer({ ...listingFixture(), title });
  expect(plan).toMatchObject({ ...disabled, issue: "title" });
  expect(plan).not.toHaveProperty("item");
});

describe("synthetic offer creation and readback", () => {
  const plan = planUnpublishedOffer(listingFixture());
  if (plan.issue !== null) throw new Error("Invalid fixture");
  const created = { status: 201, offerId: "synthetic-offer" };
  const read = { status: 200, offerId: created.offerId, sku: plan.offer.sku,
    marketplaceId: "EBAY_US", format: "FIXED_PRICE", offerStatus: "UNPUBLISHED" };

  it("distinguishes an observed unpublished offer from ownership and permission", () => {
    expect(compareFakeUnpublishedOffer(plan, created, read)).toEqual({
      state: "observed-unpublished", createdId: created.offerId, ownership: "unproven",
      simulation: true, canPublish: false, canDelete: false, canRetry: false,
    });
  });
  it.each([null, { status: 201 }, { ...created, status: 409 }, { ...created, offerId: "" }])(
    "never adopts a readback after a missing or invalid create response", response => {
      expect(compareFakeUnpublishedOffer(plan, response, read)).toMatchObject({
        state: "needs-review", createdId: null, canRetry: false,
      });
    });
  it.each([
    null, { ...read, status: 404 }, { ...read, sku: "other" }, { ...read, offerId: "different" },
    { ...read, marketplaceId: "EBAY_GB" }, { ...read, format: "AUCTION" }, { ...read, offerStatus: "PUBLISHED" },
    { ...read, listing: { listingId: "unexpected" } }, { ...read, warnings: ["unexpected"] },
  ])("holds contradictory or incomplete observations and retains the initial reference", response => {
    expect(compareFakeUnpublishedOffer(plan, created, response)).toMatchObject({
      state: "needs-review", createdId: created.offerId, canRetry: false, canDelete: false, canPublish: false,
    });
  });
});

it("uses the same strict readback for synthetic saved-ID recovery and never grants a write", () => {
  const plan = planUnpublishedOffer(listingFixture());
  if (plan.issue) throw Error();
  const created = { status: 201, offerId: "synthetic-offer" };
  const response = { ...plan.offer, status: 200, offerId: created.offerId, offerStatus: "UNPUBLISHED",
    hideBuyerDetails: false, listingDuration: "GTC", pricingSummary: {},
    listingPolicies: { eBayPlusIfEligible: false }, tax: { applyTax: false } };
  const result = { simulation: true, createdId: created.offerId, ownership: "unproven",
    canPublish: false, canDelete: false, canRetry: false };
  expect(compareFakeUnpublishedOffer(plan, created, response)).toEqual({ ...result, state: "observed-unpublished" });
  for (const change of [{ offerStatus: "PUBLISHED" }, { listingId: null }, { sku: "changed" },
    { offerId: "other" }, { tax: {} }, { tax: { applyTax: true } }, { price: 1 }]) {
    expect(compareFakeUnpublishedOffer(plan, created, { ...response, ...change }))
      .toEqual({ ...result, state: "needs-review" });
  }
});
