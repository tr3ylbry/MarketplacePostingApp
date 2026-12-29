import Link from "next/link";
import { notFound } from "next/navigation";
import { listingService } from "../../../application/server";
import { reverbDraftSnapshot } from "../../../application/reverbServer";
import { MarketplaceProgress } from "../../../features/listings/components/MarketplaceProgress";
import { PlatformPreview } from "../../../features/listings/components/PlatformPreview";
import { DeleteListingButton } from "../../../features/listings/components/DeleteListingButton";
import { requireUser } from "../../../auth/session";
import { LocalStatus } from "../../../features/listings/components/LocalStatus";
import { ImageGallery } from "../../../features/listings/components/ImageGallery";

export const dynamic = "force-dynamic";
export default async function ListingPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser();
  const listing = await listingService().getListing(user.id, id);
  if (!listing) notFound();
  return <section className="panel-stack">
    <div className="panel listing-overview">
      <div className="overview-title">
        <h2>{listing.title}</h2>
        <Link className="primary-button" href={`/listings/${encodeURIComponent(id)}/edit`}>Edit listing</Link>
        <Link className="secondary-button" prefetch={false} href={`/listings/${encodeURIComponent(id)}/similar`}>Sell a similar item</Link>
        <DeleteListingButton id={id} version={listing.updatedAt} />
      </div>
      <nav aria-label="Listing sections">
        <a href="#marketplace-progress">Posting progress</a>
        <a href="#listing-photos">Photos &amp; downloads</a>
        {listing.selectedPlatforms.length > 0 && <a href="#manual-preview">Review &amp; copy</a>}
      </nav>
      <LocalStatus key={listing.updatedAt} id={listing.id} status={listing.status} version={listing.updatedAt} />
    </div>
    <MarketplaceProgress listing={listing} reverb={await reverbDraftSnapshot(user.id, listing)} />
    <ImageGallery listing={listing} />
    <PlatformPreview listing={listing} />
  </section>;
}
