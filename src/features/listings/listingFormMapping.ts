import {
  attributesSchema, createListing, listingSchema, marketplaceDetailsSchema, updateListing,
  type Listing, type CreateListingInput as DomainInput,
} from "../../domain/listing";
import { createMoney, formatMoney, parseListingAmount, type Money } from "../../domain/money";
import { imageName, imageNames, imagesFromNames } from "../../domain/listingImage";
import type { CreateListingInput } from "./listingFormInput";

export function toDomainInput(input: CreateListingInput, previous?: Listing | null): DomainInput {
  return {
    title: input.title, description: input.description, condition: input.condition,
    // A selection-only edit must preserve a distinct saved category.
    category: previous && previous.attributes.type === input.type.trim() ? previous.category : input.type,
    askingPrice: createMoney(parseListingAmount(input.price)),
    acquisitionCost: input.purchasePrice.trim() ? createMoney(parseListingAmount(input.purchasePrice)) : undefined,
    shippingRate: input.shippingRate.trim() ? createMoney(parseListingAmount(input.shippingRate)) : undefined,
    attributes: attributesSchema.parse({ ...input, videoUrl: input.youtubeLink }),
    selectedPlatforms: input.selectedPlatforms, marketplaceDetails: marketplaceDetailsSchema.parse(input),
  };
}
// A legacy amount that needs correction must not be rounded by opening the editor.
function editableAmount(value?: Money) {
  if (value && !Number.isFinite(parseListingAmount(value.amount))) return String(value.amount);
  return formatMoney(value);
}
// Project the reusable fields on the server. Never spread a saved record or
// carry photo, marketplace, contact, pricing or operation identity into a draft.
export function similarItem(listing: Listing) {
  const { brand, model, type } = listing.attributes;
  return {
    title: listing.title, description: listing.description,
    brand, model, type, selectedPlatforms: [...listing.selectedPlatforms],
  };
}
export type SimilarItem = ReturnType<typeof similarItem>;

export function toFormInput(listing: Listing): CreateListingInput {
  const { videoUrl, ...attributes } = listing.attributes;
  return {
    ...attributes, ...listing.marketplaceDetails,
    title: listing.title, description: listing.description, condition: listing.condition,
    price: listing.askingPrice.amount,
    purchasePrice: editableAmount(listing.acquisitionCost), shippingRate: editableAmount(listing.shippingRate),
    youtubeLink: videoUrl,
    selectedPlatforms: [...listing.selectedPlatforms], imageNames: imageNames(listing.images),
  };
}
export function createListingFromForm(input: CreateListingInput): Listing {
  const listing = createListing(toDomainInput(input));
  return listingSchema.parse({ ...listing, images: imagesFromNames(listing.id, input.imageNames) });
}
export function updateListingFromForm(listing: Listing, input: CreateListingInput): Listing {
  const updated = updateListing(listing, toDomainInput(input, listing));
  // Match each occurrence once, including duplicate filenames, to retain media identity.
  const remaining = [...listing.images];
  const images = imagesFromNames(listing.id, input.imageNames).map(image => {
    const index = remaining.findIndex(old => imageName(old) === imageName(image));
    if (index < 0) return image;
    const [old] = remaining.splice(index, 1);
    return { ...old, order: image.order };
  });
  return listingSchema.parse({ ...updated, images });
}
