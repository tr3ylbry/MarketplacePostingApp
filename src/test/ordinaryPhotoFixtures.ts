import sharp from "sharp";
import { createHash } from "node:crypto";
import { jpegSegment } from "./photoPrivacyFixtures";
import { photoTransformer } from "../infrastructure/storage/photoDerivative/transformPhoto";
import { photoWork, type PhotoMime, type PhotoPixels, decodeBenchmarkPhoto } from "./ordinaryPhotoComparison";

export interface PhotoScene { id: string; split: "calibration" | "validation"; kind: "camera" | "amp" | "guitar" | "mixer"; width: number; height: number; seed: number; mime: PhotoMime; orientation: number; alpha: boolean }
// Disjoint scene/seed sets fixed before measurement. Never derive a validation scene from calibration.
export const ORDINARY_PHOTO_SCENES: readonly PhotoScene[] = Object.freeze([
  { id: "cal-camera", split: "calibration", kind: "camera", width: 960, height: 640, seed: 17, mime: "image/jpeg", orientation: 1, alpha: false },
  { id: "cal-amp", split: "calibration", kind: "amp", width: 640, height: 960, seed: 31, mime: "image/jpeg", orientation: 2, alpha: false },
  { id: "cal-guitar", split: "calibration", kind: "guitar", width: 768, height: 1024, seed: 43, mime: "image/jpeg", orientation: 3, alpha: false },
  { id: "cal-mixer", split: "calibration", kind: "mixer", width: 1024, height: 768, seed: 67, mime: "image/jpeg", orientation: 4, alpha: false },
  { id: "cal-opaque-png", split: "calibration", kind: "amp", width: 800, height: 600, seed: 83, mime: "image/png", orientation: 1, alpha: false },
  { id: "cal-alpha", split: "calibration", kind: "camera", width: 800, height: 600, seed: 79, mime: "image/png", orientation: 1, alpha: true },
  { id: "val-amp", split: "validation", kind: "amp", width: 1024, height: 768, seed: 101, mime: "image/jpeg", orientation: 5, alpha: false },
  { id: "val-camera", split: "validation", kind: "camera", width: 640, height: 960, seed: 127, mime: "image/jpeg", orientation: 6, alpha: false },
  { id: "val-guitar", split: "validation", kind: "guitar", width: 960, height: 640, seed: 149, mime: "image/jpeg", orientation: 7, alpha: false },
  { id: "val-mixer", split: "validation", kind: "mixer", width: 768, height: 1024, seed: 163, mime: "image/jpeg", orientation: 8, alpha: false },
  { id: "val-opaque-png", split: "validation", kind: "camera", width: 768, height: 1024, seed: 197, mime: "image/png", orientation: 1, alpha: false },
  { id: "val-alpha", split: "validation", kind: "mixer", width: 960, height: 640, seed: 181, mime: "image/png", orientation: 1, alpha: true },
].map(scene => Object.freeze(scene as PhotoScene)));
export const PHOTO_SIMULATIONS = Object.freeze([
  { id: "identity", expectedSameContent: true }, { id: "reencode95", expectedSameContent: true },
  { id: "reencode90", expectedSameContent: true }, { id: "reencode80", expectedSameContent: true },
  { id: "resize75", expectedSameContent: true }, { id: "resize50", expectedSameContent: true },
  { id: "unrelated", expectedSameContent: false }, { id: "condition-mark-change", expectedSameContent: false },
  { id: "crop-fill", expectedSameContent: false }, { id: "missing-detail", expectedSameContent: false },
  { id: "rotate180", expectedSameContent: false }, { id: "mirror", expectedSameContent: false },
  { id: "color-cast", expectedSameContent: false }, { id: "corrupt", expectedSameContent: false },
  { id: "truncated", expectedSameContent: false }, { id: "flatten-alpha", expectedSameContent: false },
].map(simulation => Object.freeze(simulation)));
export type SimulationId = typeof PHOTO_SIMULATIONS[number]["id"];
export function conditionDetailPoint(scene: PhotoScene, pixels: Pick<PhotoPixels, "width" | "height">) {
  const points = [[.66,.65],[.34,.65],[.34,.35],[.66,.35],[.65,.66],[.35,.66],[.35,.34],[.65,.34]];
  const [x,y] = points[scene.orientation - 1]; return { x: Math.floor(x * pixels.width), y: Math.floor(y * pixels.height) };
}
const clamp = (n: number) => Math.max(0, Math.min(255, Math.round(n)));
/** Procedural product illustrations, not photographs or observed provider output; no text/fonts/PII. */
export function ordinaryScenePixels(scene: PhotoScene): PhotoPixels {
  const { width: w, height: h, seed, kind, alpha } = scene, channels = alpha ? 4 : 3, raw = Buffer.alloc(w * h * channels);
  for (let y = 0; y < h; y++) for (let x = 0; x < w; x++) {
    const u = x / w, v = y / h, grain = ((Math.imul(x >> 2, 31) ^ Math.imul(y >> 2, 17) ^ seed) & 3) - 1;
    let object = false;
    if (kind === "camera") object = u > .18 && u < .82 && v > .28 && v < .73 || u > .3 && u < .52 && v > .22 && v < .3;
    if (kind === "amp") object = u > .2 && u < .8 && v > .18 && v < .83;
    if (kind === "guitar") object = Math.pow((u - .49) / .24, 2) + Math.pow((v - .67) / .23, 2) < 1 || u > .46 && u < .55 && v > .1 && v < .63;
    if (kind === "mixer") object = u > .18 && u < .83 && v > .19 && v < .84;
    let rgb = [211 + 15 * u - 9 * v, 203 + 12 * u - 9 * v, 186 + 16 * u - 6 * v];
    if (object) {
      const highlight = 25 * Math.cos((u - .5) * 3), texture = ((x + seed) % 9 < 2 || (y + seed) % 9 < 2) ? 9 : 0;
      rgb = kind === "guitar" ? [114 + highlight + grain, 58 + highlight / 2, 29 + grain] : [32 + highlight + grain, 39 + highlight + grain, 46 + highlight + grain];
      if (kind === "amp" && v > .34 && u > .24 && u < .76 && v < .78) rgb = [69 + texture + grain, 67 + texture, 59 + texture];
      if (kind === "camera") {
        const radius = Math.hypot((u - .56) * 1.1, v - .52);
        if (radius < .18) rgb = [20 + (Math.floor(radius * 400) % 9) * 3, 28 + radius * 50, 36 + radius * 80];
        if (radius < .07) rgb = [21 + u * 18, 57 + v * 30, 76 + u * 24];
      }
      if (kind === "mixer" || kind === "amp" && v < .29) {
        const cellX = (u * 9 + seed / 31) % 1, cellY = (v * 8) % 1;
        if (Math.hypot(cellX - .5, cellY - .5) < .16) rgb = [168, 157, 133];
        if (kind === "mixer" && cellX > .43 && cellX < .53 && v > .62) rgb = [18, 20, 21];
      }
      if (kind === "guitar" && u > .47 && u < .54) rgb = [125 + ((x + seed) % 6 < 1 ? 80 : 0), 108, 72];
      // Visible small condition detail; no added diagnostic marker or embedded identity.
      if (u > .64 && u < .68 && v > .64 && v < .66) rgb = [157 + grain, 151 + grain, 134 + grain];
    }
    const at = (y * w + x) * channels;
    for (let c = 0; c < 3; c++) raw[at + c] = clamp(rgb[c]);
    if (alpha) raw[at + 3] = object ? 255 : clamp(40 + u * 60); // Includes semi-transparent background, no flattening.
  }
  return { width: w, height: h, channels, raw };
}
function exifOrientation(orientation: number) {
  const block = Buffer.alloc(32); block.write("Exif\0\0", "ascii"); block.write("II", 6); block.writeUInt16LE(42, 8); block.writeUInt32LE(8, 10);
  block.writeUInt16LE(1, 14); block.writeUInt16LE(274, 16); block.writeUInt16LE(3, 18); block.writeUInt32LE(1, 20); block.writeUInt16LE(orientation, 24);
  return jpegSegment(225, block);
}
export async function makeOrdinaryReference(scene: PhotoScene, signal: AbortSignal) {
  const pixels = ordinaryScenePixels(scene); let source: Buffer | undefined, derivativeBytes: Buffer | undefined, decodedPixels: PhotoPixels | undefined, handedOff = false;
  try {
    const reference = await photoWork(signal, async window => {
      const encoder = sharp(pixels.raw, { raw: { width: pixels.width, height: pixels.height, channels: pixels.channels } }).timeout({ seconds: window.seconds() });
      try { source = scene.mime === "image/jpeg" ? await encoder.jpeg({ quality: 95, chromaSubsampling: "4:4:4" }).toBuffer() : await encoder.png({ compressionLevel: 6 }).toBuffer(); }
      finally { encoder.destroy(); }
      if (scene.mime === "image/jpeg") { const encoded = source; source = Buffer.concat([encoded.subarray(0, 2), exifOrientation(scene.orientation), encoded.subarray(2)]); encoded.fill(0); }
      const sourceDigest = createHash("sha256").update(source).digest("hex");
      const derivative = await photoTransformer.transform(source, scene.mime, signal, performance.now() + Math.min(4000, window.seconds() * 1000)); derivativeBytes = derivative.bytes; window.check();
      if (createHash("sha256").update(source).digest("hex") !== sourceDigest) throw Error("Generated original changed.");
      const decoded = await decodeBenchmarkPhoto(derivative.bytes, scene.mime, window); decodedPixels = decoded;
      return { bytes: derivative.bytes, mime: scene.mime, decoded, sourceDigest, derivativeDigest: derivative.derivativeDigest, recipe: derivative.recipe, originalUnchanged: true };
    });
    handedOff = true; return reference;
  } finally { pixels.raw.fill(0); source?.fill(0); if (!handedOff) { derivativeBytes?.fill(0); decodedPixels?.raw.fill(0); } }
}
export async function simulatedPhotoResponse(scene: PhotoScene, reference: Awaited<ReturnType<typeof makeOrdinaryReference>>, id: string, signal: AbortSignal): Promise<{ bytes: Buffer; mime: PhotoMime }> {
  if (id === "identity") return { bytes: Buffer.from(reference.bytes), mime: reference.mime };
  if (id === "truncated") return { bytes: Buffer.from(reference.bytes.subarray(0, Math.floor(reference.bytes.length / 2))), mime: reference.mime };
  if (id === "corrupt") return { bytes: Buffer.from("not-an-image-generated-control"), mime: reference.mime };
  let resultBytes: Buffer | undefined, handedOff = false;
  try { const result = await photoWork(signal, async window => {
    const p = reference.decoded, raw = Buffer.from(p.raw); let image: ReturnType<typeof sharp> | undefined;
    try {
      if (id === "unrelated") {
        const other = ordinaryScenePixels({ ...scene, width: p.width, height: p.height, kind: scene.kind === "camera" ? "guitar" : "camera", seed: scene.seed + 1009 });
        try { other.raw.copy(raw); } finally { other.raw.fill(0); }
      }
      if (id === "condition-mark-change" || id === "missing-detail") {
        const size = id === "missing-detail" ? 46 : scene.split === "calibration" ? 14 : 3;
        const point = conditionDetailPoint(scene, p), left = point.x - Math.floor(size / 2), top = point.y - Math.floor(size / 2);
        for (let y = top; y < top + size; y++) for (let x = left; x < left + size; x++) for (let c = 0; c < 3; c++) raw[(y * p.width + x) * p.channels + c] = id === "missing-detail" ? 63 : 185;
      }
      image = sharp(raw, { raw: { width: p.width, height: p.height, channels: p.channels } }).timeout({ seconds: window.seconds() });
      if (id.startsWith("resize")) image = image.resize(Math.round(p.width * (id === "resize75" ? .75 : .5)), Math.round(p.height * (id === "resize75" ? .75 : .5)), { kernel: "lanczos3" });
      if (id === "crop-fill") { const dx = Math.floor(p.width / 40), dy = Math.floor(p.height / 40); image = image.extract({ left: dx, top: dy, width: p.width - 2 * dx, height: p.height - 2 * dy }).resize(p.width, p.height, { fit: "fill" }); }
      if (id === "rotate180") image = image.rotate(180);
      if (id === "mirror") image = image.flop();
      if (id === "color-cast") image = image.linear([1, 1, 1], [18, -5, -20]);
      if (id === "flatten-alpha") image = image.flatten({ background: "#ffffff" });
      const jpeg = p.channels === 3 && id.startsWith("reencode"), mime = jpeg ? "image/jpeg" as const : "image/png" as const;
      const bytes = await (jpeg ? image.jpeg({ quality: Number(id.slice(8)), chromaSubsampling: "4:4:4" }) : image.png({ compressionLevel: id === "reencode90" ? 9 : 6 })).toBuffer(); resultBytes = bytes; window.check();
      return { bytes, mime };
    } finally { raw.fill(0); image?.destroy(); }
  }); handedOff = true; return result; }
  finally { if (!handedOff) resultBytes?.fill(0); }
}
