"use client";
import { useState } from "react";
import { useRouter } from "next/navigation";
import type { Listing, PlatformSiteKey } from "../../../domain/listing";
import { createListingAction, updateListingAction, deleteListingAction } from "../../../app/listings/actions";
import { deleteListingPrompt } from "./DeleteListingButton";
import { needsReview } from "./ListingChanges";
import { editorRoutes, type EditorDestination } from "../EditorNavigation";
import { ListingForm } from "./ListingForm";
import { MarketplacePicker } from "./MarketplacePicker";
import { toDomainInput } from "../listingFormMapping";
import type { CreateListingInput } from "../listingFormInput";
import { ImageGallery } from "./ImageGallery";

export function ListingEditor({ initialListing }: { initialListing: Listing | null }) {
  const router = useRouter();
  const [listing, setListing] = useState(initialListing);
  const [platforms, setPlatforms] = useState<PlatformSiteKey[]>(initialListing?.selectedPlatforms ?? []);
  const [choosing, setChoosing] = useState(!initialListing);
  const [pending, setPending] = useState(false);
  const [changingPhotos, setChangingPhotos] = useState(false);
  const [latest, setLatest] = useState<Listing | null>(null);
  function photoChanged(next: Listing) {
    if (!listing || listing.id !== next.id) return;
    if (needsReview(listing, next)) {
      setListing({ ...listing, images: next.images });
      setLatest(next);
    } else {
      setListing(next);
      setLatest(null);
    }
  }
  const [error, setError] = useState<string | null>(null);
  function leave(destination: EditorDestination) {
    router.push(editorRoutes[destination]);
  }
  async function save(input: CreateListingInput, exit?: EditorDestination) {
    setPending(true); setError(null);
    try {
      const payload = { ...toDomainInput(input, listing), imageNames: input.imageNames };
      const result = listing ? await updateListingAction(listing.id, payload, listing.updatedAt) : await createListingAction(payload);
      if (!result.ok) {
        if (result.latest && result.latest.id === listing?.id) setLatest(result.latest);
        else setError(result.error);
        return false;
      }
      setListing(result.data);
      if (exit) leave(exit);
      else if (!listing) router.replace(`/listings/${encodeURIComponent(result.data.id)}/edit`);
      return true;
    } catch { setError("Could not save the listing. Your edits are still here; try again."); return false; }
    finally { setPending(false); }
  }
  async function remove(id: string) {
    if (!listing || listing.id !== id || !window.confirm(deleteListingPrompt)) return;
    setPending(true); setError(null);
    try {
      const result = await deleteListingAction(id, listing.updatedAt);
      if (!result.ok) { setError(result.error); return; }
      router.push("/listings"); router.refresh();
    } catch { setError("Could not delete the listing. Try again."); }
    finally { setPending(false); }
  }
  if (choosing) return <MarketplacePicker selectedPlatforms={platforms} onToggle={platform => setPlatforms(current => current.includes(platform) ? current.filter(value => value !== platform) : [...current, platform])} onContinue={() => setChoosing(false)} />;
  return <>
    {error ? <p role="alert">{error}</p> : null}
    {pending ? <p role="status">Saving changes…</p> : null}
    <fieldset disabled={pending || changingPhotos} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <ListingForm busy={pending || changingPhotos} listing={listing} latest={changingPhotos ? null : latest}
        onReview={apply => {
          if (apply && latest) setListing(latest);
          setLatest(null);
          setError(apply ? null : "Your edits are based on an older version. Save to review newer changes again.");
        }} mode={listing ? "edit" : "create"} initialSelectedPlatforms={platforms} hasSavedListings
        onCreate={input => save(input)} onUpdate={(_id, input) => save(input)}
        onSaveAndExit={save} onDelete={remove}
        onContinueToPreview={() => { if (listing) router.push(`/listings/${encodeURIComponent(listing.id)}`); }}
        onLeave={leave} />
    </fieldset>
    {listing ? <ImageGallery listing={listing} onChange={photoChanged} onChanging={setChangingPhotos} disabled={pending || !!latest} /> : null}
  </>;
}
