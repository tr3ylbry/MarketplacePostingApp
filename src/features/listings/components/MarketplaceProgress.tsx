import Link from "next/link";
import { isManualNote, manualSiteSchema } from "../../../domain/marketplaceListing";
import { marketplaceMappers } from "../../../platforms";
import { ManualPosts, type ManualEntry } from "./ManualPosts";
import { isClosedListing, type Listing } from "../../../domain/listing";
import type { reverbDraftSnapshot } from "../../../application/reverbServer";
import { planUnpublishedOffer } from "../../../application/ebayUnpublishedOffer";
import { offerIssues } from "../../ebay/UnpublishedOfferPreview";
import { photoTargets } from "../../../platforms/photoTargets";

type Snapshot = Awaited<ReturnType<typeof reverbDraftSnapshot>>;
const ebayLimit = photoTargets.find(target => target.key === "ebay")!.limit;

function ReverbStatus({ listing, snapshot }: { listing: Listing; snapshot: Snapshot }) {
  if (!snapshot) return <p>Saved status unavailable. Reopen the listing before preparing a draft.</p>;
  const { environment, shop, reconnect, attempted, requestShop, reference } = snapshot;
  const records = listing.marketplaceListings.filter(row => row.marketplace === "reverb" &&
    (row.externalListingId || row.providerEnvironment || row.providerShopId) &&
    (!row.providerEnvironment || row.providerEnvironment === environment));
  const [record] = records;
  if (!shop || reconnect) return <>
    <strong>{reconnect ? "Reconnect required" : "Disconnected"}</strong>
    <p>{attempted || record ? "Reconnect the original shop to check the previous draft." : "Connect your shop to review draft options."}</p>
    <p><Link prefetch={false} href="/settings/integrations/reverb">Reverb connection settings</Link></p>
  </>;
  if (records.length > 1 || (attempted && requestShop !== shop) ||
      (record && (record.providerShopId !== shop || record.providerEnvironment !== environment)) ||
      (reference && record?.externalListingId && reference !== record.externalListingId)) {
    return <p>Conflicting shop or draft records. Resolve the identity on Reverb before creating a draft.</p>;
  }
  if ((attempted && !reference) || (reference && !record?.externalListingId)) {
    return <><strong>Draft outcome uncertain</strong>
      <p>Do not create another draft. Wait for any pending action to finish, then choose Refresh Reverb Status.</p></>;
  }
  if (record) {
    const state = record.providerState;
    return <>
      <strong>{state === "missing" ? "Missing at last check" : state === "draft" ? "Draft on file" : "Review saved status"}</strong>
      <p>{state && !["draft", "missing"].includes(state) ? "Manage this listing on Reverb." :
        "Local edits do not update Reverb. Refresh Reverb Status before making changes."}</p>
      {record.providerCheckedAt && <p>Last checked <time dateTime={record.providerCheckedAt}>
        {new Date(record.providerCheckedAt).toUTCString()}</time></p>}
    </>;
  }
  if (isClosedListing(listing.status)) return <p>Sold or archived locally. New drafts are unavailable.</p>;
  const needs = [];
  if (!listing.attributes.brand) needs.push("brand");
  if (!listing.attributes.model) needs.push("model");
  if (!listing.images.length) needs.push("a private photo");
  if (listing.images.some(image => image.source.kind === "filename")) needs.push("replacement files for legacy photos");
  return <>
    <strong>No linked draft for this shop</strong>
    <p>{needs.length ? "Edit the listing first. Required changes include " + needs.join(", ") + "." :
      "Load options to review category, condition and shipping before creating a draft."}</p>
  </>;
}

// Server-only presentation of local facts. No credential or remote actions.
export function MarketplaceProgress({ listing, reverb }: { listing: Listing; reverb: Snapshot }) {
  const base = "/listings/" + encodeURIComponent(listing.id);
  const { issue } = planUnpublishedOffer(listing);
  const photos = listing.images.filter(image => image.source.kind === "vercel-blob").length;
  const manual: ManualEntry[] = [];
  for (const site of manualSiteSchema.options) {
    const selected = listing.selectedPlatforms.includes(site);
    const markedAt = listing.marketplaceListings.find(row => row.marketplace === site && isManualNote(row))?.publishedAt;
    if (!selected && !markedAt) continue;
    const { label, limit } = photoTargets.find(target => target.key === site)!;
    manual.push({ site, label, selected, markedAt, photos: Math.min(limit, photos),
      missing: marketplaceMappers[site].validate(listing).errors.length });
  }
  const reviewReverb = isClosedListing(listing.status) || reverb?.attempted || listing.marketplaceListings.some(row => row.marketplace === "reverb" &&
    (row.externalListingId || row.providerState || row.providerEnvironment));
  return <section aria-labelledby="marketplace-progress" className="panel">
    <h2 id="marketplace-progress">Marketplace progress</h2>
    <p>Saved information only. Opening this page does not contact any marketplace.</p>
    <div className="marketplace-progress-grid">
      <section aria-labelledby="ebay-progress">
        <h3 id="ebay-progress"><img src="/marketplace-icons/ebay-tile.png" width="32" height="32" alt="" />eBay · US unpublished offer</h3>
        <strong>{issue ? "Review needed" : "Local preview only"}</strong>
        <p>{issue ? offerIssues[issue] : "Preview your saved title and quantity without uploading photos. Offer creation is disabled."}</p>
        {listing.selectedPlatforms.includes("ebay") && photos > 0
          ? <p>For manual posting, use the first {Math.min(photos, ebayLimit)} saved {photos === 1 ? "photo" : "photos"} in
            the eBay folder of the <a href="#listing-photos">photo bundle</a>. Check metadata before sharing.</p>
          : <p>No photo is required for this preview. Select eBay and add private photos to include them in a manual download.</p>}
        <Link prefetch={false} className="secondary-button" href={base + "/ebay"}>Prepare eBay review</Link>
      </section>
      <section aria-labelledby="reverb-progress">
        <h3 id="reverb-progress"><img src="/marketplace-icons/reverb-tile.png" width="32" height="32" alt="" />Reverb{reverb && " · " + reverb.environment.toUpperCase()}</h3>
        <ReverbStatus listing={listing} snapshot={reverb} />
        <Link prefetch={false} className="secondary-button" href={base + "/reverb"}>{reviewReverb ? "Review Reverb status" : "Prepare Reverb Draft"}</Link>
      </section>
    </div>
    {manual.length > 0 && <ManualPosts id={listing.id} version={listing.updatedAt}
      closed={isClosedListing(listing.status)} entries={manual} />}
  </section>;
}
