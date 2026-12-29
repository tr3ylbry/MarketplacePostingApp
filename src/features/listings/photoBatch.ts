import { prepareImageAction, finalizeImageAction } from "../../app/listings/imageActions";
import type { Listing } from "../../domain/listing";
import { MAX_IMAGE_BYTES, MAX_IMAGE_COUNT } from "../../domain/listingImage";
import { convertImageForUpload } from "./photoUploadProcessing";
import { PhotoError } from "./photoError";

function sendFile(url: string, file: File, signal: AbortSignal, progress: (percent: number) => void) {
  const request = new XMLHttpRequest();
  const abort = () => request.abort();
  return new Promise<void>((resolve, reject) => {
    signal.throwIfAborted();
    request.open("PUT", url);
    request.timeout = 120000;
    request.setRequestHeader("Content-Type", file.type);
    request.upload.onprogress = event => {
      if (!signal.aborted && event.lengthComputable) progress(Math.round(event.loaded / event.total * 100));
    };
    request.onerror = request.ontimeout = () => reject(new PhotoError("Upload interrupted. Unfinished uploads expire after five minutes."));
    request.onabort = () => reject(signal.reason);
    request.onload = () => request.status >= 200 && request.status < 300
      ? resolve() : reject(new PhotoError("Upload rejected. Check the file and try again."));
    signal.addEventListener("abort", abort, { once: true });
    request.send(file);
  }).finally(() => signal.removeEventListener("abort", abort));
}

export async function uploadPhotos(
  listing: Listing, files: File[], signal: AbortSignal,
  status: (text: string) => void, saved: (next: Listing) => void,
) {
  const available = MAX_IMAGE_COUNT - listing.images.length;
  if (files.length > available) throw new PhotoError(`Choose no more than ${available} additional images.`);
  // Bound every input before conversion or starting a partial batch.
  if (files.some(file => !file.size || file.size > MAX_IMAGE_BYTES)) {
    throw new PhotoError("Choose nonempty images, up to 10 MiB each.");
  }
  let completed = 0;
  for (const original of files) {
    const position = `${completed + 1} of ${files.length}`;
    const count = `${completed} of ${files.length} photos saved.`;
    let saving = false;
    try {
      signal.throwIfAborted();
      status(`Preparing ${position} · ${original.name}…`);
      const file = await convertImageForUpload(original);
      signal.throwIfAborted();
      const prepared = await prepareImageAction(listing.id, { filename: file.name, contentType: file.type, size: file.size });
      signal.throwIfAborted();
      if (!prepared.ok) throw new PhotoError(prepared.error);
      await sendFile(prepared.data.url, file, signal, percent => status(`Uploading ${position} · ${percent}%`));
      signal.throwIfAborted();
      status(`Saving ${position} · ${file.name}…`);
      // A submitted save cannot be recalled. Wait for it, preserving the
      // existing same-reservation recovery unless the seller has stopped.
      saving = true;
      const finalize = () => finalizeImageAction(listing.id, prepared.data.imageId);
      const result = await finalize().catch(() => { signal.throwIfAborted(); return finalize(); });
      if (!result.ok) throw new PhotoError(result.error);
      saved(result.data);
      completed++;
    } catch (error) {
      if (saving) {
        const earlier = completed ? `${completed} saved before this file. ` : "";
        const detail = error instanceof PhotoError ? `${error.message} ` : "";
        throw new PhotoError(`${earlier}Could not confirm photo ${position}. ${detail}Reopen the saved listing to check before uploading again.`);
      }
      if (signal.aborted) return `Upload stopped. ${count}`;
      const detail = error instanceof PhotoError ? error.message : "Check the file format and your connection.";
      throw new PhotoError(`${count} Stopped at ${original.name}. ${detail}`);
    }
  }
  return `${completed} photo${completed === 1 ? "" : "s"} saved privately.`;
}
