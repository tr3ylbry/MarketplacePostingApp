import { ListingDashboard } from "../features/listings/components/ListingDashboard";
import { ListingForm } from "../features/listings/components/ListingForm";
import { PlatformPreview } from "../features/listings/components/PlatformPreview";
import { useListings } from "../features/listings/hooks/useListings";

export default function App() {
  const { listings, createListing, selectedListing, selectListing } = useListings();

  return (
    <main className="app-shell">
      <section className="hero">
        <p className="eyebrow">Marketplace Posting Assistant</p>
        <h1>Draft once, preview for eBay and Reverb.</h1>
        <p className="hero-copy">
          This prototype saves drafts in this browser. It keeps photo filenames,
          not the images, and never publishes a listing.
        </p>
      </section>

      <section className="workspace">
        <ListingForm onCreate={createListing} />
        <PlatformPreview listing={selectedListing} />
      </section>

      <ListingDashboard
        listings={listings}
        selectedListingId={selectedListing?.id ?? null}
        onSelect={selectListing}
      />
    </main>
  );
}
