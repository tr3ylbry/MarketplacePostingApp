import { createListingFromForm as createListing } from "../features/listings/listingFormMapping";
import { listingFixture } from "../test/fixtures";
import { ebayMapper } from "./ebay";

describe("ebayMapper", () => {
  it("truncates long titles and limits images", () => {
    const listing = createListing({
      selectedPlatforms: ["ebay"],
      brand: "Fender",
      model: "Stratocaster",
      type: "Electric Guitar",
      year: "",
      finish: "",
      manufacturerCountry: "",
      ebayCategory: "Guitars",
      offerupCategory: "",
      offerupSubcategory: "",
      facebookCategory: "",
      craigslistCategory: "",
      reverbCategory: "",
      reverbSubcategory: "",
      reverbAdditionalSubcategory: "",
      title:
        "Very Long Vintage Guitar Title That Should Definitely Be Trimmed Before It Reaches The eBay Limit",
      description:
        "Clean instrument with fresh strings, original case, and fully working electronics.",
      price: 1200,
      condition: "good",
      youtubeLink: "",
      purchasePrice: "",
      shippingRate: "",
      craigslistCity: "Phoenix",
      craigslistZipCode: "85032",
      craigslistSizeDimensions: "",
      craigslistPhoneNumber: "602-555-0199",
      craigslistContactName: "Trey",
      craigslistStreet: "",
      craigslistCrossStreet: "",
      imageNames: Array.from({ length: 30 }, (_, index) => `photo-${index + 1}.jpg`),
    });

    const formatted = ebayMapper.createDraft(listing);

    const titleField = formatted.fields.find((field) => field.key === "title");
    const fieldLabels = formatted.fields.map((field) => field.label);
    const photoSet = formatted.photoSets[0];

    expect(titleField?.value.length).toBeLessThanOrEqual(80);
    expect(fieldLabels).toEqual([
      "Item Title",
      "Category",
      "Item Condition",
      "Brand",
      "Type",
      "Model",
      "Price",
      "Description",
    ]);
    expect(photoSet.imageNames).toHaveLength(24);
    expect(ebayMapper.validate(listing).warnings).toContain("Title truncated to 80 characters for eBay.");
    expect(ebayMapper.validate(listing).warnings).toContain("Using first 24 images for eBay.");
    expect(formatted.notes).toContain(
      "Check the category, shipping and payment details on eBay before posting.",
    );
  });
});

it.each(["🎸", "e\u0301", "👩‍🎨"])("keeps %s intact at the manual preview length boundary", cluster => {
  const listing = listingFixture({ title: "a".repeat(78) + cluster + " sale" });
  expect(ebayMapper.createDraft(listing).fields.find(field => field.key === "title")?.value).toBe("a".repeat(78) + "…");
});

it("keeps category guesses and posting instructions out of buyer copy", () => {
  const listing = listingFixture({ description: "Good shape. Includes original bag.\n\nPickup only." });
  const draft = ebayMapper.createDraft(listing);
  expect(draft.fields.find(field => field.key === "description")?.value).toBe(listing.description);
  expect(draft.fields.find(field => field.key === "category")?.value).toBe("Suggested: Guitars");
});
