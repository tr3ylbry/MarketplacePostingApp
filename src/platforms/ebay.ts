/// <reference lib="es2022.intl" />
import { imageNames } from "../domain/listingImage";
import type { Listing } from "../domain/listing";
import { getSuggestedCategories } from "./categorySuggestions";
import { photoTargets } from "./photoTargets";
import type { MarketplaceMapper } from "./types";

const EBAY_TITLE_LIMIT = 80;
const EBAY_TARGET = photoTargets.find((target) => target.key === "ebay")!;

function truncate(input: string, maxLength: number): string {
  if (input.length <= maxLength) {
    return input;
  }

  // Keep the conservative UTF-16 limit without cutting a symbol, combining
  // mark or joined emoji where the browser supports grapheme segmentation.
  const segments = typeof Intl.Segmenter === "function"
    ? new Intl.Segmenter("en", { granularity: "grapheme" }).segment(input) : input;
  let prefix = "";
  for (const part of segments) {
    const next = typeof part === "string" ? part : part.segment;
    if (prefix.length + next.length >= maxLength) break;
    prefix += next;
  }
  return prefix.trimEnd() + "…";
}

export const ebayMapper: MarketplaceMapper = {
  key: "ebay",
  label: "eBay",
  sites: ["ebay"],
  validate(listing: Listing) {
    const notes: string[] = [];
    if (listing.title.length > EBAY_TITLE_LIMIT) {
      notes.push(`Title truncated to ${EBAY_TITLE_LIMIT} characters for eBay.`);
    }

    if (imageNames(listing.images).length > EBAY_TARGET.limit) {
      notes.push(`Using first ${EBAY_TARGET.limit} images for eBay.`);
    }

    if (!listing.attributes.brand) {
      notes.push("Brand is commonly needed in eBay item specifics.");
    }

    if (!listing.attributes.type) {
      notes.push("Type is commonly needed in eBay item specifics.");
    }

    if (!listing.attributes.model) {
      notes.push("Model is commonly needed in eBay item specifics.");
    }

    return { warnings: notes, errors: [] };
  },
  createDraft(listing: Listing) {
    const suggestedCategories = getSuggestedCategories(listing);
    const conditionLabel = listing.condition.replace(/-/g, " ");
    const title = truncate(listing.title, EBAY_TITLE_LIMIT);

    const limitedImages = imageNames(listing.images).slice(0, EBAY_TARGET.limit);

    return {
      platform: "eBay",
      fields: [
        { key: "title", label: "Item Title", value: title },
        { key: "category", label: "Category", value: suggestedCategories.ebayCategory },
        { key: "condition", label: "Item Condition", value: conditionLabel },
        { key: "brand", label: "Brand", value: listing.attributes.brand },
        { key: "type", label: "Type", value: listing.attributes.type },
        { key: "model", label: "Model", value: listing.attributes.model },
        { key: "price", label: "Price", value: listing.askingPrice.amount > 0 ? listing.askingPrice.amount.toFixed(2) : "" },
        {
          key: "description",
          label: "Description",
          value: listing.description,
          multiline: true,
        },
      ],
      photoSets: [
        {
          key: EBAY_TARGET.key,
          label: EBAY_TARGET.label,
          limit: EBAY_TARGET.limit,
          imageNames: limitedImages,
        },
      ],
      notes: ["Check the category, shipping and payment details on eBay before posting."],
    };
  },
};
