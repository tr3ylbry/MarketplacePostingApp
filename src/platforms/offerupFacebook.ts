import { imageNames } from "../domain/listingImage";
import type { Listing } from "../domain/listing";
import { getSuggestedCategories } from "./categorySuggestions";
import { photoTargets } from "./photoTargets";
import type { MarketplaceMapper } from "./types";

const OFFERUP_TARGET = photoTargets.find((target) => target.key === "offerup")!;
const FACEBOOK_TARGET = photoTargets.find(
  (target) => target.key === "facebook-marketplace",
)!;

function destinationLabel(listing: Listing) {
  const offerup = listing.selectedPlatforms.includes("offerup");
  const facebook = listing.selectedPlatforms.includes("facebook-marketplace");
  if (offerup && !facebook) return OFFERUP_TARGET.label;
  if (facebook && !offerup) return FACEBOOK_TARGET.label;
  return "OfferUp / Facebook Marketplace";
}

export const offerupFacebookMapper: MarketplaceMapper = {
  key: "offerup-facebook",
  label: "OfferUp / Facebook Marketplace",
  sites: ["offerup", "facebook-marketplace"],
  validate(listing: Listing) {
    const notes: string[] = [];
    const platformLabel = destinationLabel(listing);
    if (!listing.title) {
      notes.push(`Title is required for ${platformLabel}.`);
    }

    if (!listing.description) {
      notes.push(`Description is required for ${platformLabel}.`);
    }

    if (!listing.condition) {
      notes.push(`Condition is required for ${platformLabel}.`);
    }

    if (!Number.isFinite(listing.askingPrice.amount) || listing.askingPrice.amount <= 0) {
      notes.push(`Price is required for ${platformLabel}.`);
    }

    return { errors: notes, warnings: [] };
  },
  createDraft(listing: Listing) {
    const suggestedCategories = getSuggestedCategories(listing);
    const usesOfferUp = listing.selectedPlatforms.includes("offerup");
    const usesFacebook = listing.selectedPlatforms.includes("facebook-marketplace");
    const platformLabel = destinationLabel(listing);

    return {
      platform: platformLabel,
      fields: [
        { key: "title", label: "Title", value: listing.title },
        { key: "price", label: "Price", value: listing.askingPrice.amount > 0 ? listing.askingPrice.amount.toFixed(2) : "" },
        ...(usesOfferUp && usesFacebook
          ? [
              {
                key: "offerupCategory",
                label: "Category (OfferUp)",
                value: suggestedCategories.offerupCategory,
              },
              {
                key: "facebookCategory",
                label: "Category (Facebook Marketplace)",
                value: suggestedCategories.facebookCategory,
              },
            ]
          : usesOfferUp
            ? [
                {
                  key: "offerupCategory",
                  label: "Category",
                  value: suggestedCategories.offerupCategory,
                },
              ]
            : [
                {
                  key: "facebookCategory",
                  label: "Category",
                  value: suggestedCategories.facebookCategory,
                },
              ]),
        ...(usesOfferUp
          ? [
              {
                key: "offerupSubcategory",
                label: "Sub-Category (OfferUp)",
                value: suggestedCategories.offerupSubcategory,
              },
            ]
          : []),
        { key: "condition", label: "Condition", value: listing.condition },
        ...(usesOfferUp
          ? [{ key: "brand", label: "Brand (OfferUp)", value: listing.attributes.brand }]
          : []),
        ...(usesOfferUp
          ? [{ key: "type", label: "Type (OfferUp)", value: listing.attributes.type }]
          : []),
        {
          key: "description",
          label: "Description",
          value: listing.description,
          multiline: true,
        },
      ],
      photoSets: [
        ...(usesOfferUp
          ? [
              {
                key: OFFERUP_TARGET.key,
                label: OFFERUP_TARGET.label,
                limit: OFFERUP_TARGET.limit,
                imageNames: imageNames(listing.images).slice(0, OFFERUP_TARGET.limit),
              },
            ]
          : []),
        ...(usesFacebook
          ? [
              {
                key: FACEBOOK_TARGET.key,
                label: FACEBOOK_TARGET.label,
                limit: FACEBOOK_TARGET.limit,
                imageNames: imageNames(listing.images).slice(0, FACEBOOK_TARGET.limit),
              },
            ]
          : []),
      ],
      notes: [
        "Check the category on each selected site before posting.",
        ...(usesOfferUp && !listing.images.length ? ["Add at least one photo before posting on OfferUp."] : []),
      ],
    };
  },
};
