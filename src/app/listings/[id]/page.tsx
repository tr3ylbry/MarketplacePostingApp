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
    <div className="panel"><h2>{listing.title}</h2><Link className="secondary-button" href={`/listings/${encodeURIComponent(id)}/edit`}>Edit listing</Link>{" "}<DeleteListingButton id={id} version={listing.updatedAt} />
      <LocalStatus key={listing.updatedAt} id={listing.id} status={listing.status} version={listing.updatedAt} />
    </div>
    <MarketplaceProgress listing={listing} reverb={await reverbDraftSnapshot(user.id, listing)} />
    <ImageGallery listing={listing} />
    <PlatformPreview listing={listing} />
  </section>;
}
