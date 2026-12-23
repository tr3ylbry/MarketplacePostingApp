import { OfferSimulation } from "@ebay-offer-simulation";
import Link from "next/link";
import { notFound } from "next/navigation";
import { requireUser } from "../../../../auth/session";
import { listingService } from "../../../../application/server";
import { ebayService, offerHistory } from "../../../../application/ebayServer";
import { safeEbayError } from "../../../../application/ebayConnection";
import { UnpublishedOfferPreview } from "../../../../features/ebay/UnpublishedOfferPreview";
import { EbayPreparation } from "../../../../features/ebay/EbayPreparation";
import { EbaySellerReadiness } from "../../../../features/ebay/EbaySellerReadiness";
import { EbayPrivatePhotos } from "../../../../features/ebay/EbayPrivatePhotos";
import { imageName } from "../../../../domain/listingImage";
import { mediaRuntime } from "@ebay-media";

export const dynamic = "force-dynamic";
export default async function EbayPreparationPage({ params }: { params: Promise<{ id: string }> }) {
  const { id } = await params;
  const user = await requireUser();
  const listing = await listingService().getListing(user.id, id);
  if (!listing) notFound();
  let preparation;
  try {
    // Local persisted state only. No metadata/token/provider request on render.
    const status = await ebayService().status(user.id);
    const connected = status.state === "connected" || status.state === "expired";
    const reviewKey = id + ":" + listing.updatedAt + ":" + status.state + ":" + status.connectedAt;
    preparation = <>
      {connected && <OfferSimulation listingId={id} version={listing.updatedAt} />}
      <EbayPreparation key={reviewKey} listingId={id} version={listing.updatedAt} brand={listing.attributes.brand}
        model={listing.attributes.model} connected={connected} />
      <EbaySellerReadiness key={reviewKey} listingId={id} version={listing.updatedAt} connected={connected} authorized={status.readinessAuthorized} />
      <EbayPrivatePhotos key={reviewKey} listingId={id} version={listing.updatedAt} connected={connected} simulationAvailable={mediaRuntime().enabled} photos={listing.images.map(image => ({ id: image.id, order: image.order,
        name: imageName(image), supported: image.source.kind === "vercel-blob" && ["image/jpeg", "image/png"].includes(image.source.contentType) }))} />
    </>;
  } catch (error) {
    preparation = <section className="panel">
      <h2>eBay preparation — SANDBOX</h2>
      <p role="alert">{safeEbayError(error)}</p>
      <Link href="/settings/integrations/ebay">eBay connection settings</Link>
    </section>;
  }
  return <div className="panel-stack">
    <UnpublishedOfferPreview listing={listing} history={await offerHistory(user.id, listing.id)} />
    {preparation}
  </div>;
}
