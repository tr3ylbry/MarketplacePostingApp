"use client";
import type { PhotoBundlePlan } from "../photoBundle";
import Image from "next/image";
import { useEffect, useLayoutEffect, useRef, useState } from "react";
import type { Listing } from "../../../domain/listing";
import { imageName, MAX_IMAGE_COUNT, type ListingImage } from "../../../domain/listingImage";
import { removeImageAction, reorderImagesAction } from "../../../app/listings/imageActions";
import { PhotoError } from "../photoError";
import { uploadPhotos } from "../photoBatch";
import { CaptureImport } from "./CaptureImport";
import { CaptureSelection, type PhotoPack } from "./CaptureSelection";
import "./photo.css";

export function imageReadPath(listingId: string, imageId: string) {
  return `/api/listings/${encodeURIComponent(listingId)}/images/${encodeURIComponent(imageId)}`;
}
function PrivatePhoto({ image, label }: { image: ListingImage; label: string }) {
  const [failed, setFailed] = useState(false);
  const [version, setVersion] = useState(0);
  return <>
    <Image unoptimized width={180} height={180} referrerPolicy="no-referrer"
      src={imageReadPath(image.listingId, image.id) + "?v=" + version}
      alt={image.altText || imageName(image)} onError={() => setFailed(true)} />
    {failed && <button className="secondary-button" type="button" aria-label={"Retry " + label}
      onClick={() => { setFailed(false); setVersion(previous => previous + 1); }}>Retry image</button>}
  </>;
}

export function ImageGallery({ listing, onChange, onChanging, disabled = false }: { listing: Listing; onChange?: (listing: Listing) => void; onChanging?: (busy: boolean) => void; disabled?: boolean }) {
  const [readingPack, setReadingPack] = useState(false);
  const [pack, setPack] = useState<PhotoPack | null>(null);
  const [selection, setSelection] = useState<File[]>([]);
  const [ready, setReady] = useState(false);
  // Server-rendered controls must not accept files before handlers are attached.
  useEffect(() => { setReady(true); }, []);
  const [busy, setBusy] = useState(false);
  const [status, setStatus] = useState("");
  const [error, setError] = useState<string | null>(null);
  const changeOperation = useRef<AbortController | null>(null);
  const [uploading, setUploading] = useState(false);
  const [dragging, setDragging] = useState(false);
  const uploadInput = useRef<HTMLInputElement>(null);
  const photoItems = useRef(new Map<string, HTMLLIElement>());
  const focusAfterChange = useRef<{ id: string | null } | null>(null);
  const mounted = useRef(false);
  const bundleOperation = useRef<{ controller: AbortController; timedOut: boolean } | null>(null);
  const downloadCleanups = useRef(new Set<() => void>());
  const bundleButton = useRef<HTMLButtonElement | null>(null);
  const [partition, setPartition] = useState<{ listing: Listing; parts: PhotoBundlePlan[] } | null>(null);
  const parts = partition?.listing === listing ? partition.parts : [];
  const focusBundle = useRef(false);
  const [bundling, setBundling] = useState(false);
  useEffect(() => {
    mounted.current = true;
    const cleanups = downloadCleanups.current;
    return () => {
      mounted.current = false;
      changeOperation.current?.abort();
      bundleOperation.current?.controller.abort();
      for (const cleanup of cleanups) cleanup();
    };
  }, []);
  // Restore focus as the controls become enabled, before the browser paints
  // a completed operation with focus left on the document body.
  useLayoutEffect(() => {
    if (busy) return;
    if (focusBundle.current) { bundleButton.current?.focus(); focusBundle.current = false; }
    if (!focusAfterChange.current) return;
    const { id } = focusAfterChange.current;
    (id ? photoItems.current.get(id) : uploadInput.current)?.focus();
    focusAfterChange.current = null;
  }, [busy, listing.images]);
  const images = [...listing.images].sort((a, b) => a.order - b.order);
  const names = images.map(imageName);
  function label(index: number) {
    const name = names[index];
    return names.indexOf(name) === names.lastIndexOf(name) ? name : name + " (photo " + (index + 1) + ")";
  }
  const cover = images.find(image => image.source.kind === "vercel-blob");
  async function run(operation: (signal: AbortSignal) => Promise<string>, isUpload = false) {
    if (readingPack || !ready || disabled || !onChange || changeOperation.current || bundleOperation.current) return;
    const controller = new AbortController();
    changeOperation.current = controller;
    onChanging?.(true);
    setUploading(isUpload);
    setBusy(true); setError(null); setStatus("");
    try {
      const message = await operation(controller.signal);
      if (mounted.current) setStatus(message);
    } catch (error) {
      if (!mounted.current) return;
      setStatus("");
      setError(error instanceof PhotoError ? error.message : "Could not confirm the photo change. Reload to check before trying again.");
    } finally {
      changeOperation.current = null;
      if (mounted.current) {
        if (isUpload) focusAfterChange.current = { id: null };
        setUploading(false); setBusy(false); onChanging?.(false);
      }
    }
  }
  function upload(files: File[]) {
    if (!files.length || !onChange) return;
    void run(signal => uploadPhotos(listing, files, signal, text => {
      if (mounted.current) setStatus(text);
    }, next => { if (mounted.current) onChange(next); }), true);
  }
  async function move(index: number, target: number) {
    await run(async () => {
      const previous = images.map(image => image.id);
      const ids = [...previous];
      const [moved] = ids.splice(index, 1);
      ids.splice(target, 0, moved);
      const result = await reorderImagesAction(listing.id, ids, previous);
      if (!result.ok) throw new PhotoError(result.error);
      if (mounted.current) onChange?.(result.data);
      focusAfterChange.current = { id: moved };
      return `Moved ${imageName(images[index])} to position ${target + 1} of ${images.length}.`;
    });
  }
  async function remove(index: number) {
    const image = images[index];
    if (!window.confirm("Remove photo " + (index + 1) + " (" + imageName(image) + ") from this listing? This cannot be undone.")) return;
    await run(async () => {
      const result = await removeImageAction(listing.id, image.id);
      if (!result.ok) throw new PhotoError(result.error);
      if (mounted.current) onChange?.(result.data);
      const remaining = result.data.images;
      focusAfterChange.current = { id: remaining[Math.min(index, remaining.length - 1)]?.id ?? null };
      return "Photo removed from this local listing.";
    });
  }
  async function bundle(button: HTMLButtonElement, partIndex?: number) {
    // A synchronous ref guard also covers clicks before React commits disabled controls.
    if (bundleOperation.current || changeOperation.current || busy || disabled) return;
    const operation = { controller: new AbortController(), timedOut: false };
    bundleOperation.current = operation;
    bundleButton.current = button;
    const { signal } = operation.controller;
    const current = () => mounted.current && bundleOperation.current === operation;
    let deadline: ReturnType<typeof setTimeout> | undefined;
    setBusy(true); setBundling(true); setError(null); setStatus("Planning photo bundle…");
    try {
      const [{ planPhotoBundleParts, buildListingPhotoBundle }, { readBundlePhoto, initiateBundleDownload, BUNDLE_TIMEOUT_MS }] = await Promise.all([
        import("../photoBundle"), import("../photoBundleDownload"),
      ]);
      signal.throwIfAborted();
      const plans = partIndex === undefined ? planPhotoBundleParts(listing, images.flatMap(image => image.source.kind === "vercel-blob"
        ? [{ id: image.id, name: imageName(image), size: image.source.size }] : [])) : parts;
      if (partIndex === undefined && plans.length > 1) {
        setPartition({ listing, parts: plans });
        setStatus("");
        setError("The full ZIP exceeds 32 MiB of source photos or 64 MiB of ZIP data. No download started. Choose a part below.");
        return;
      }
      const plan = plans[partIndex ?? 0];
      if (!plan) throw new PhotoError("The listing changed. Plan the bundle again.");
      deadline = setTimeout(() => { operation.timedOut = true; operation.controller.abort(); }, BUNDLE_TIMEOUT_MS);
      const zip = await buildListingPhotoBundle(plan,
        (photo, signal) => readBundlePhoto(imageReadPath(listing.id, photo.id), photo.size, signal),
        { signal, onProgress: (phase, completed, total) => { if (current()) setStatus(`${phase} photo bundle: ${completed} of ${total}…`); } });
      signal.throwIfAborted();
      const cleanup = initiateBundleDownload(zip, plan.downloadName, signal, cleanup => downloadCleanups.current.delete(cleanup));
      downloadCleanups.current.add(cleanup);
      if (current()) setStatus(partIndex === undefined ? "Photo bundle prepared." : `Part ${partIndex + 1} of ${parts.length} prepared.`);
    } catch (error) {
      if (current()) {
        setStatus(signal.aborted && !operation.timedOut ? "Photo bundle cancelled." : "");
        if (operation.timedOut) setError("Photo bundle timed out. Check your connection and try again with fewer photos.");
        else if (!signal.aborted) setError(error instanceof PhotoError ? error.message : "Photo bundle failed. Try again.");
      }
    } finally {
      clearTimeout(deadline);
      if (current()) { focusBundle.current = true; setBusy(false); setBundling(false); }
      if (bundleOperation.current === operation) bundleOperation.current = null;
    }
  }
  return <section className="panel" id="listing-photos" aria-label="Listing photos" aria-busy={busy}>
    <div className="photo-heading">
      <h3>Photos</h3>
      <span>{images.length} of {MAX_IMAGE_COUNT} slots used</span>
    </div>
    {uploading ? <button type="button" className="secondary-button" onClick={() => {
      changeOperation.current?.abort();
      setStatus("Stopping uploads. A save already in progress can still finish.");
    }}>Stop uploads</button> : null}
    {bundling ? <button type="button" className="secondary-button" onClick={() => bundleOperation.current?.controller.abort()}>Cancel photo bundle</button> : null}
    <p role="status">{status}</p>
    {error ? <p role="alert">{error}</p> : null}
    <fieldset disabled={!ready || disabled || busy || readingPack}>
      {onChange && <label className="photo-drop" data-dragging={dragging}
        onDragOver={event => {
          event.preventDefault();
          if (!busy && !disabled && event.dataTransfer.types.includes("Files")) setDragging(true);
        }}
        onDragLeave={() => setDragging(false)}
        onDrop={event => {
          event.preventDefault();
          setDragging(false);
          upload(Array.from(event.dataTransfer.files));
        }}>
        <strong>Upload photos</strong>
        <span>Choose files or drop them here. Photos save privately as you add them.</span>
        <input ref={uploadInput} type="file" aria-label="Upload photos" aria-describedby="photo-input-limits"
          accept="image/jpeg,image/png,image/webp,.heic,.heif" multiple onChange={event => {
            const files = Array.from(event.target.files ?? []);
            event.target.value = "";
            upload(files);
          }} />
        <span id="photo-input-limits">JPEG, PNG or WebP · 10 MiB each. HEIC/HEIF converts to JPEG.</span>
      </label>}
      {onChange && (pack ? <>
        <CaptureSelection existing pack={pack} selected={selection}
          onSelect={setSelection} onClear={() => { setSelection([]); setPack(null); }} />
        {selection.length > MAX_IMAGE_COUNT - images.length &&
          <p role="alert">Too many photos selected. Remaining slots: {MAX_IMAGE_COUNT - images.length}.</p>}
        <button type="button" className="primary-button"
          disabled={!selection.length || selection.length > MAX_IMAGE_COUNT - images.length} onClick={() => {
          upload(selection);
          setPack(null);
          setSelection([]);
        }}>Upload selected photos ({selection.length})</button>
      </> : <CaptureImport existing disabled={!ready || disabled || busy}
        onChanging={setReadingPack} onImport={setPack} />)}
      {!images.length && <p>No photos yet.{!onChange && " Edit this listing to add photos."}</p>}
      {cover && !listing.selectedPlatforms.length &&
        <p>Select a marketplace in the editor and save to download a photo bundle.</p>}
      {cover && listing.selectedPlatforms.length > 0 ? <>
        <button className="secondary-button" type="button" onClick={event => bundle(event.currentTarget)} aria-describedby="photo-bundle-limits">Download Photo Bundle</button>
        {parts.length > 0 && <div className="bundle-parts">
          <p>Download each part separately. Extract all parts into the same folder to keep the original photo order.</p>
          {parts.map((part, index) => <button key={part.downloadName} className="secondary-button" type="button"
            onClick={event => bundle(event.currentTarget, index)} aria-describedby="photo-bundle-limits">
            Download part {index + 1} of {parts.length} · {(part.layout.zipBytes / 1048576).toFixed(1)} MiB
          </button>)}
        </div>}
        <p id="photo-bundle-limits">Uses the last saved marketplace selection. Files may contain location or camera metadata. Check them before sharing. Bundle limits: 32 MiB of needed photos and 64 MiB ZIP. Marketplace folders may repeat photos.</p>
      </> : null}
      {images.length > 0 && <ol className="photo-grid" data-editable={!!onChange}>
        {images.map((image, index) => <li key={image.id} data-image-id={image.id} tabIndex={-1} aria-label={`Photo ${index + 1}: ${imageName(image)}`} ref={element => { if (element) photoItems.current.set(image.id, element); else photoItems.current.delete(image.id); }}>
          {image.source.kind === "vercel-blob" ? <PrivatePhoto image={image} label={label(index)} /> :
            <p>Filename only. Upload the original file, then remove this entry.</p>}
          <p>{index + 1}. {imageName(image)}</p>
          {image === cover && <span className="photo-cover">Cover</span>}
          {onChange && <div className="photo-tools">
            {image.source.kind === "vercel-blob" && image !== cover &&
              <button type="button" className="photo-make-cover" aria-label={`Make ${label(index)} cover`} onClick={() => move(index, 0)}>Make cover</button>}
            <button type="button" disabled={index === 0} aria-label={`Move ${label(index)} earlier`} onClick={() => move(index, index - 1)}>Earlier</button>
            <button type="button" disabled={index === images.length - 1} aria-label={`Move ${label(index)} later`} onClick={() => move(index, index + 1)}>Later</button>
            <button type="button" className="photo-remove" aria-label={`Remove ${label(index)}`} onClick={() => remove(index)}>Remove</button>
          </div>}
        </li>)}
      </ol>}
    </fieldset>
  </section>;
}
