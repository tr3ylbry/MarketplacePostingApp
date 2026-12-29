"use client";
import { useLayoutEffect, useRef, useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import type { Listing, PlatformSiteKey } from "../../../domain/listing";
import { createListingAction, updateListingAction, deleteListingAction } from "../../../app/listings/actions";
import { deleteListingPrompt } from "./DeleteListingButton";
import { needsReview } from "./ListingChanges";
import { editorRoutes, type EditorDestination } from "../EditorNavigation";
import { ListingForm } from "./ListingForm";
import { MarketplacePicker } from "./MarketplacePicker";
import { toDomainInput, type SimilarItem } from "../listingFormMapping";
import type { CreateListingInput } from "../listingFormInput";
import { ImageGallery } from "./ImageGallery";

export function ListingEditor({ initialListing, template }: { initialListing: Listing | null; template?: SimilarItem }) {
  const router = useRouter();
  const [listing, setListing] = useState(initialListing);
  const [platforms, setPlatforms] = useState<PlatformSiteKey[]>(initialListing?.selectedPlatforms ?? template?.selectedPlatforms ?? []);
  const [choosing, setChoosing] = useState(!initialListing && !template);
  const [pending, setPending] = useState(false);
  const saving = useRef(false);
  const [navigating, navigate] = useTransition();
  const [uncertainCreate, setUncertainCreate] = useState(false);
  const blocked = pending || navigating || uncertainCreate;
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
  const failure = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (error || uncertainCreate) failure.current?.focus();
  }, [error, uncertainCreate]);

  function leave(destination: EditorDestination) {
    navigate(() => router.push(editorRoutes[destination]));
  }
  async function save(input: CreateListingInput, exit?: EditorDestination) {
    if (saving.current || blocked || changingPhotos || latest) return null;
    saving.current = true;
    setPending(true);
    setError(null);
    try {
      // Photos are saved through their own actions. Never submit stale names
      // or unrelated metadata in an ordinary listing edit.
      const payload = toDomainInput(input, listing);
      const result = listing ? await updateListingAction(listing.id, payload, listing.updatedAt) : await createListingAction(payload);
      if (!result.ok) {
        if (!listing) setUncertainCreate(true);
        else if (result.latest && result.latest.id === listing.id) setLatest(result.latest);
        else setError(result.error);
        return null;
      }
      setListing(result.data);
      if (exit) leave(exit);
      else if (!listing) navigate(() => router.replace(`/listings/${encodeURIComponent(result.data.id)}/edit`));
      return result.data;
    } catch {
      // A lost reply does not tell us whether the insert committed. Unlike
      // versioned updates, a second create would issue another listing ID.
      if (!listing) setUncertainCreate(true);
      else setError("Save unconfirmed. Your edits are still here. Check the latest copy in inventory before saving again.");
      return null;
    } finally {
      saving.current = false;
      setPending(false);
    }
  }
  async function remove(id: string) {
    if (!listing || listing.id !== id || !window.confirm(deleteListingPrompt)) return;
    setPending(true); setError(null);
    try {
      const result = await deleteListingAction(id, listing.updatedAt);
      if (!result.ok) { setError(result.error); return; }
      navigate(() => { router.push("/listings"); router.refresh(); });
    } catch { setError("Deletion unconfirmed. Check inventory before trying again."); }
    finally { setPending(false); }
  }
  if (choosing) return <MarketplacePicker selectedPlatforms={platforms} onToggle={platform => setPlatforms(current => current.includes(platform) ? current.filter(value => value !== platform) : [...current, platform])} onContinue={() => setChoosing(false)} />;
  return <>
    {(uncertainCreate || error) && <div ref={failure} tabIndex={-1} className="editor-failure" role="alert">
      {uncertainCreate ? <>
        <strong>We couldn’t confirm the save.</strong>
        <p>Your draft is still here. Saving again could create a duplicate.{" "}
          <a href="/listings" target="_blank" rel="noopener noreferrer">Check inventory in a new tab</a> first.
          If the listing is there, open that copy and leave this page without saving.</p>
        <button type="button" className="secondary-button" onClick={() => setUncertainCreate(false)}>
          I checked and the listing is missing
        </button>
      </> : error}
    </div>}
    {pending ? <p role="status">Saving changes…</p> : null}
    <fieldset disabled={pending || navigating || changingPhotos} style={{ border: 0, padding: 0, margin: 0, minWidth: 0 }}>
      <ListingForm template={template} busy={pending || navigating || changingPhotos} uncertainCreate={uncertainCreate} listing={listing} latest={changingPhotos ? null : latest}
        onReview={apply => {
          if (apply && latest) setListing(latest);
          setLatest(null);
          setError(apply ? null : "Your edits are based on an older version. Save to review newer changes again.");
        }} initialSelectedPlatforms={platforms}
        onSave={save} onDelete={remove}
        onContinueToPreview={() => { if (listing) navigate(() => router.push(`/listings/${encodeURIComponent(listing.id)}`)); }}
        onLeave={leave} />
    </fieldset>
    {listing ? <ImageGallery listing={listing} onChange={photoChanged} onChanging={setChangingPhotos} disabled={blocked || !!latest} /> : null}
  </>;
}
