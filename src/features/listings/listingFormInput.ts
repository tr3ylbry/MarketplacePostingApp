import { parseListingAmount } from "../../domain/money";
import type { PlatformSiteKey } from "../../domain/listing";
import { reverbRequiredErrors } from "../../platforms/reverbValidation";

export interface CreateListingInput {
  selectedPlatforms: PlatformSiteKey[];
  brand: string;
  model: string;
  type: string;
  year: string;
  finish: string;
  manufacturerCountry: string;
  ebayCategory: string;
  offerupCategory: string;
  offerupSubcategory: string;
  facebookCategory: string;
  craigslistCategory: string;
  reverbCategory: string;
  reverbSubcategory: string;
  reverbAdditionalSubcategory: string;
  title: string;
  description: string;
  // Saved values are numeric. Preserve the draft verbatim until it is valid.
  price: number | string;
  condition: string;
  youtubeLink: string;
  purchasePrice: string;
  shippingRate: string;
  craigslistCity: string;
  craigslistZipCode: string;
  craigslistSizeDimensions: string;
  craigslistPhoneNumber: string;
  craigslistContactName: string;
  craigslistStreet: string;
  craigslistCrossStreet: string;
  imageNames: string[];
}

const MAX_TEXT_FIELD_LENGTH = 35;
const MAX_IMAGE_COUNT = 40;

export function invalidOptionalAmount(value: string) {
  return value.trim() !== "" && !Number.isFinite(parseListingAmount(value));
}

type Field = keyof CreateListingInput;
type Issue = { field: Field; message: string };

// The 35-character limit is for short attributes. A listing title and a full
// video link can be considerably longer. Marketplace limits apply in preview.
const shortFields = [
  ["brand", "Brand / Make"], ["model", "Model"], ["type", "Type"],
  ["year", "Year"], ["finish", "Finish"], ["manufacturerCountry", "Manufacturer country"],
  ["condition", "Condition"], ["craigslistCity", "City"], ["craigslistZipCode", "Zip code"],
  ["craigslistSizeDimensions", "Size / dimensions"], ["craigslistPhoneNumber", "Phone number"],
  ["craigslistContactName", "Contact name"], ["craigslistStreet", "Street"],
  ["craigslistCrossStreet", "Cross street"],
] as const;

export function listingInputIssues(input: CreateListingInput, saved?: CreateListingInput) {
  const errors: Issue[] = [];
  const report = (field: Field, message: string) => errors.push({ field, message });
  const usesReverb = input.selectedPlatforms.includes("reverb");

  if (input.selectedPlatforms.length === 0) {
    report("selectedPlatforms", "Select at least one marketplace.");
  }
  if (input.title.trim().length < 4) report("title", "Title must be at least 4 characters.");
  if (input.description.trim().length < 20) report("description", "Description must be at least 20 characters.");

  const price = parseListingAmount(input.price);
  if (!Number.isFinite(price) && String(input.price).trim()) {
    report("price", "Price must be a USD amount with at most two decimal places.");
  } else if (!(price > 0)) {
    report("price", "Price must be greater than 0.");
  }

  if (usesReverb) {
    const required = reverbRequiredErrors({
      brand: input.brand, model: input.model,
      shippingRate: input.shippingRate.trim() ? { amount: parseListingAmount(input.shippingRate), currency: "USD" } : undefined,
    });
    // Full readiness, including category, is shown in preview.
    for (const field of ["model", "brand", "shippingRate"] as const) {
      if (field === "shippingRate" && input.shippingRate.trim()) continue;
      if (required[field]) report(field, required[field]);
    }
  }
  for (const [field, label] of [["purchasePrice", "What You Paid"], ["shippingRate", "Shipping rate"]] as const) {
    if (invalidOptionalAmount(input[field])) {
      report(field, `${label} must be a non-negative USD amount with at most two decimal places.${usesReverb ? "" : " Select Reverb to correct it."}`);
    }
  }

  if (input.selectedPlatforms.includes("craigslist")) {
    for (const [field, label] of [
      ["craigslistCity", "City"], ["craigslistZipCode", "Zip code"],
      ["craigslistPhoneNumber", "Phone number"], ["craigslistContactName", "Contact name"],
    ] as const) {
      if (!input[field].trim()) report(field, `${label} (Craigslist) is required.`);
    }
  }
  if (input.imageNames.length > MAX_IMAGE_COUNT) report("imageNames", "You can upload up to 40 photos.");

  // Keep imported attributes intact during unrelated edits. Retain the
  // original limit for new values, without silently truncating typed text.
  for (const [field, label] of shortFields) {
    if (input[field] !== saved?.[field] && input[field].trim().length > MAX_TEXT_FIELD_LENGTH) {
      report(field, `${label} must be 35 characters or fewer.`);
    }
  }
  return errors;
}

export function validateListingInput(input: CreateListingInput): string[] {
  return listingInputIssues(input).map(issue => issue.message);
}
