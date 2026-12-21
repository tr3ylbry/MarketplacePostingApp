import Link from "next/link";
import type { Listing } from "../../domain/listing";
import { planUnpublishedOffer } from "../../application/ebayUnpublishedOffer";

export const offerIssues = {
  "not-draft": "Only local drafts can preview a new offer.",
  "existing-record": "This item already has a local eBay record. Review it before planning another offer.",
  title: "Edit the local title to use 1–80 characters for eBay.",
};

// Server component. Keep the listing, photo records and connection out of client props.
export function UnpublishedOfferPreview({ listing }: { listing: Listing }) {
  const plan = planUnpublishedOffer(listing);
  return <section className="panel" aria-labelledby="offer-preview-heading">
    <p className="panel-kicker">Local preview · eBay Sandbox</p>
    <h2 id="offer-preview-heading">Unpublished offer preview</h2>
    {plan.issue !== null ? <p>{offerIssues[plan.issue]}</p> : <>
      <p><strong>{plan.item.fields.product.title}</strong></p>
      <p>This preview uses your saved draft. You can review it without photos or an eBay connection.</p>
      <details>
        <summary>View item and offer details</summary>
        <h3>Inventory item</h3>
        <dl>
          <dt>Proposed SKU</dt><dd>{plan.item.sku}</dd>
          <dt>Quantity</dt><dd>{plan.item.fields.availability.shipToLocationAvailability.quantity}</dd>
        </dl>
        <h3>Unpublished offer</h3>
        <p>The offer would use the same SKU as the inventory item.</p>
        <dl>
          <dt>Marketplace</dt><dd>United States ({plan.offer.marketplaceId})</dd>
          <dt>Format</dt><dd>Fixed price ({plan.offer.format})</dd>
          <dt>Use eBay catalog details</dt><dd>{plan.offer.includeCatalogProductDetails ? "Yes" : "No"}</dd>
        </dl>
        <p>This first draft leaves out price, photos, category, condition, seller policies and location.
          The SKU still needs to be checked against your eBay inventory.</p>
      </details>
      <p>Preview only. No item or offer is sent to eBay.</p>
    </>}
    <p><Link href={`/listings/${encodeURIComponent(listing.id)}`}>Back to listing</Link>{" · "}<Link href={`/listings/${encodeURIComponent(listing.id)}/edit`}>Edit local listing</Link></p>
  </section>;
}
