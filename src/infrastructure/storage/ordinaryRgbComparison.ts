import "server-only";
import { createHash } from "node:crypto";
import sharp from "sharp";
import { borrowPhotoCapacity, type PhotoCapacity } from "../../application/photoCapacity";
import { classifyPhoto } from "./photoDerivative/photoContainer";

// This is an application comparison policy, independent of the frozen M3 recipe.
export const ORDINARY_RGB_POLICY = Object.freeze({
  version: "ordinary-rgb-exact-v1", encodedBytes: 1_048_576, maxSide: 1024,
  maxPixels: 1_048_576, minLongSide: 500, processingMs: 5_000,
});
export const ORDINARY_RGB_RECIPE = `${ORDINARY_RGB_POLICY.version};sharp=${sharp.versions.sharp};vips=${sharp.versions.vips};lcms=${sharp.versions.lcms}`;

type Photo = { readonly bytes: Uint8Array; readonly mime: "image/jpeg" | "image/png" };
type Window = { readonly wallUntil: number; readonly monoUntil: number };
type Reason = "matched" | "reference" | "unsupported" | "geometry" | "decode" | "pixels" | "cancelled" | "deadline" | "context" | "busy";
class Refused extends Error {
  constructor(readonly reason: Exclude<Reason, "matched">) { super("Ordinary RGB comparison refused."); }
}

function workWindow(window: Window, signal: AbortSignal) {
  if (!Number.isSafeInteger(window.wallUntil) || !Number.isFinite(window.monoUntil)) throw new Refused("context");
  let wall = Date.now(), mono = performance.now();
  if (!Number.isSafeInteger(wall) || !Number.isFinite(mono)) throw new Refused("context");
  const wallUntil = Math.min(window.wallUntil, wall + ORDINARY_RGB_POLICY.processingMs);
  const monoUntil = Math.min(window.monoUntil, mono + ORDINARY_RGB_POLICY.processingMs);
  function check() {
    const nextWall = Date.now(), nextMono = performance.now();
    if (signal.aborted) throw new Refused("cancelled");
    if (!Number.isSafeInteger(nextWall) || !Number.isFinite(nextMono) || nextWall < wall || nextMono < mono) throw new Refused("context");
    wall = nextWall;
    mono = nextMono;
    if (wall >= wallUntil || mono >= monoUntil) throw new Refused("deadline");
  }
  return { check, seconds() {
    check();
    const seconds = Math.floor(Math.min(wallUntil - wall, monoUntil - mono) / 1000);
    if (seconds < 1) throw new Refused("deadline");
    return seconds;
  } };
}

function copyEncoded(bytes: Uint8Array) {
  if (!(bytes instanceof Uint8Array) || !bytes.byteLength || bytes.byteLength > ORDINARY_RGB_POLICY.encodedBytes) throw new Refused("unsupported");
  return Buffer.from(bytes);
}

function inspect(bytes: Buffer, mime: Photo["mime"]) {
  let header;
  try { header = classifyPhoto(bytes, mime); } catch { throw new Refused("unsupported"); }
  const { width, height, orientation, profileDigest } = header;
  // classifyPhoto already checked PNG framing and the IHDR layout. Byte 25 is
  // its color type. Only truecolor RGB is in scope, without palette expansion.
  if (orientation !== 1 || profileDigest || (mime === "image/png" && bytes[25] !== 2)) throw new Refused("unsupported");
  if (Math.min(width, height) < 1 || Math.max(width, height) < ORDINARY_RGB_POLICY.minLongSide ||
    Math.max(width, height) > ORDINARY_RGB_POLICY.maxSide || width * height > ORDINARY_RGB_POLICY.maxPixels) throw new Refused("geometry");
  return { width, height, format: mime === "image/png" ? "png" : "jpeg" } as const;
}

async function decodeRgb(bytes: Buffer, header: ReturnType<typeof inspect>, work: ReturnType<typeof workWindow>) {
  const seconds = work.seconds();
  const image = sharp(bytes, { failOn: "warning", limitInputPixels: ORDINARY_RGB_POLICY.maxPixels,
    limitInputChannels: 3, sequentialRead: true, animated: false, unlimited: false });
  let raw: Buffer | undefined;
  try {
    const metadata = await image.timeout({ seconds }).metadata();
    work.check();
    if (metadata.format !== header.format || metadata.width !== header.width || metadata.height !== header.height ||
      metadata.depth !== "uchar" || metadata.space !== "srgb" || metadata.channels !== 3 || metadata.hasAlpha ||
      (metadata.pages ?? 1) !== 1 || (metadata.orientation ?? 1) !== 1 || metadata.exif || metadata.xmp ||
      metadata.iptc || metadata.hasProfile || metadata.icc || metadata.gainMap) throw new Refused("unsupported");
    const decoded = await image.timeout({ seconds: work.seconds() }).raw({ depth: "uchar" }).toBuffer({ resolveWithObject: true });
    raw = decoded.data;
    work.check();
    if (decoded.info.width !== header.width || decoded.info.height !== header.height || decoded.info.channels !== 3 ||
      raw.byteLength !== header.width * header.height * 3) throw new Refused("decode");
    const output = raw;
    raw = undefined;
    return output;
  } finally {
    raw?.fill(0);
    image.destroy();
  }
}

/** Called directly by trusted synthetic composition. The result describes
 * pixels only. It is not a transferable proof, receipt or URL eligibility. */
export async function compareOrdinaryRgb(reference: Photo & { readonly digest: string }, returned: Photo,
  window: Window, signal: AbortSignal, capacity: PhotoCapacity) {
  let work: ReturnType<typeof workWindow> | undefined, finish: (() => void) | undefined;
  let before: Buffer | undefined, after: Buffer | undefined, left: Buffer | undefined, right: Buffer | undefined;
  let reason: Reason;
  try {
    work = workWindow(window, signal);
    work.check();
    try { finish = borrowPhotoCapacity(capacity); } catch { throw new Refused("busy"); }
    // Snapshot both bounded inputs before any native wait. Neither caller
    // buffer survives here by reference, including when they alias each other.
    before = copyEncoded(reference.bytes);
    after = copyEncoded(returned.bytes);
    if (!/^[a-f0-9]{64}$/.test(reference.digest) || createHash("sha256").update(before).digest("hex") !== reference.digest) throw new Refused("reference");
    const a = inspect(before, reference.mime), b = inspect(after, returned.mime);
    work.check();
    if (a.width !== b.width || a.height !== b.height) throw new Refused("geometry");
    left = await decodeRgb(before, a, work);
    right = await decodeRgb(after, b, work);
    work.check();
    reason = left.equals(right) ? "matched" : "pixels";
  } catch (error) {
    reason = error instanceof Refused ? error.reason : "decode";
  } finally {
    // The awaited native promise owns capacity until settlement, even if the
    // outer caller aborts or releases its parent while the codec is running.
    left?.fill(0);
    right?.fill(0);
    before?.fill(0);
    after?.fill(0);
    finish?.();
  }
  try { work?.check(); } catch (error) { reason = error instanceof Refused ? error.reason : "context"; }
  return Object.freeze({ recipe: ORDINARY_RGB_RECIPE, verdict: reason === "matched" ? "match" : "refused", reason });
}
