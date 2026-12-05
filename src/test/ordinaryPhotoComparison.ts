// Offline benchmark only. No application consumer, proof or admission authority.
import sharp from "sharp";
import { acquirePhotoCapacity, borrowPhotoCapacity, releasePhotoCapacity } from "../application/photoCapacity";
import { classifyPhoto } from "../infrastructure/storage/photoDerivative/photoContainer";

export const PHOTO_BENCHMARK_LIMITS = Object.freeze({ encoded: 1_048_576, pixels: 1_048_576, side: 1024, minimum: 500, workMs: 5000, tile: 32 });
export type BenchmarkFailure = "invalid" | "bounds" | "cancelled" | "deadline" | "busy";
export class PhotoBenchmarkError extends Error {
  constructor(readonly reason: BenchmarkFailure) { super("Offline photo work refused."); }
}
export interface WorkWindow { check(): void; seconds(): number }
/** Await actual work settlement; cancellation never races a promise to free capacity. */
export async function photoWork<T>(signal: AbortSignal, work: (window: WorkWindow) => Promise<T>, ms: number = PHOTO_BENCHMARK_LIMITS.workMs): Promise<T> {
  if (!Number.isInteger(ms) || ms < 1 || ms > PHOTO_BENCHMARK_LIMITS.workMs) throw new PhotoBenchmarkError("bounds");
  let lease;
  try { lease = acquirePhotoCapacity(); } catch { throw new PhotoBenchmarkError("busy"); }
  const finish = borrowPhotoCapacity(lease), start = performance.now(), wallStart = Date.now();
  let lastMono = start, lastWall = wallStart;
  const check = () => {
    const mono = performance.now(), wall = Date.now();
    if (signal.aborted) throw new PhotoBenchmarkError("cancelled");
    if (!Number.isFinite(mono) || !Number.isSafeInteger(wall) || mono < lastMono || wall < lastWall || mono - start >= ms || wall - wallStart >= ms) throw new PhotoBenchmarkError("deadline");
    lastMono = mono; lastWall = wall;
  };
  try {
    check(); const result = await work({ check, seconds() { check(); const n = Math.floor((ms - (performance.now() - start)) / 1000); if (n < 1) throw new PhotoBenchmarkError("deadline"); return n; } });
    check(); return result;
  } finally { finish(); releasePhotoCapacity(lease); }
}
export interface PhotoPixels { width: number; height: number; channels: 3 | 4; raw: Buffer }
export type PhotoMime = "image/png" | "image/jpeg";
export async function decodeBenchmarkPhoto(input: Uint8Array, mime: PhotoMime, window: WorkWindow): Promise<PhotoPixels> {
  window.check();
  if (!input.length || input.length > PHOTO_BENCHMARK_LIMITS.encoded) throw new PhotoBenchmarkError("bounds");
  const bytes = Buffer.from(input); let image: ReturnType<typeof sharp> | undefined, raw: Buffer | undefined;
  try {
    const source = classifyPhoto(bytes, mime);
    if (source.width > PHOTO_BENCHMARK_LIMITS.side || source.height > PHOTO_BENCHMARK_LIMITS.side || source.width * source.height > PHOTO_BENCHMARK_LIMITS.pixels || source.orientation !== 1 || source.profileDigest) throw new PhotoBenchmarkError("bounds");
    image = sharp(bytes, { failOn: "warning", limitInputPixels: PHOTO_BENCHMARK_LIMITS.pixels, limitInputChannels: 4, sequentialRead: true, animated: false, unlimited: false }).timeout({ seconds: window.seconds() });
    const meta = await image.metadata(); window.check();
    if (meta.format !== (mime === "image/png" ? "png" : "jpeg") || meta.width !== source.width || meta.height !== source.height || meta.depth !== "uchar" || meta.space !== "srgb" ||
      ![3, 4].includes(meta.channels ?? 0) || (meta.pages ?? 1) !== 1 || (meta.orientation ?? 1) !== 1 || meta.gainMap || meta.exif || meta.xmp || meta.iptc || meta.icc) throw new PhotoBenchmarkError("invalid");
    const decoded = await image.raw({ depth: "uchar" }).toBuffer({ resolveWithObject: true }); raw = decoded.data; window.check();
    if (decoded.info.width !== source.width || decoded.info.height !== source.height || ![3, 4].includes(decoded.info.channels) || raw.length !== source.width * source.height * decoded.info.channels) throw new PhotoBenchmarkError("invalid");
    const result = { width: source.width, height: source.height, channels: decoded.info.channels as 3 | 4, raw }; raw = undefined; return result;
  } catch (e) { if (e instanceof PhotoBenchmarkError) throw e; throw new PhotoBenchmarkError("invalid"); }
  finally { raw?.fill(0); image?.destroy(); bytes.fill(0); }
}
export interface PhotoMetrics { mae: number; rmse: number; worstTile: number; edgeMae: number; changedPixels: number; alphaMax: number }
/** Unrounded full-resolution differences; no marker, alignment search or perceptual ownership claim. */
export function ordinaryPhotoMetrics(a: PhotoPixels, b: PhotoPixels, check: () => void): PhotoMetrics {
  for (const p of [a,b]) if (!Number.isSafeInteger(p.width) || !Number.isSafeInteger(p.height) || p.width < 1 || p.height < 1 || p.width > PHOTO_BENCHMARK_LIMITS.side || p.height > PHOTO_BENCHMARK_LIMITS.side || p.width * p.height > PHOTO_BENCHMARK_LIMITS.pixels || ![3,4].includes(p.channels) || !Buffer.isBuffer(p.raw)) throw new PhotoBenchmarkError("bounds");
  if (a.width !== b.width || a.height !== b.height || a.channels !== b.channels || a.raw.length !== a.width * a.height * a.channels || b.raw.length !== a.raw.length) throw new PhotoBenchmarkError("bounds");
  const columns = Math.ceil(a.width / PHOTO_BENCHMARK_LIMITS.tile), rows = Math.ceil(a.height / PHOTO_BENCHMARK_LIMITS.tile);
  const sums = new Float64Array(columns * rows), counts = new Uint32Array(sums.length);
  let absolute = 0, squared = 0, edge = 0, edges = 0, changedPixels = 0, alphaMax = 0;
  for (let y = 0; y < a.height; y++) {
    check();
    for (let x = 0; x < a.width; x++) {
      const at = (y * a.width + x) * a.channels, tile = Math.floor(y / 32) * columns + Math.floor(x / 32); let changed = false;
      for (let c = 0; c < 3; c++) {
        const delta = Math.abs(a.raw[at + c] - b.raw[at + c]); absolute += delta; squared += delta * delta; sums[tile] += delta; counts[tile]++;
        changed ||= delta !== 0;
        if (x > 0) { edge += Math.abs((a.raw[at + c] - a.raw[at + c - a.channels]) - (b.raw[at + c] - b.raw[at + c - b.channels])); edges++; }
        if (y > 0) { edge += Math.abs((a.raw[at + c] - a.raw[at + c - a.width * a.channels]) - (b.raw[at + c] - b.raw[at + c - b.width * b.channels])); edges++; }
      }
      if (a.channels === 4) { const d = Math.abs(a.raw[at + 3] - b.raw[at + 3]); alphaMax = Math.max(alphaMax, d); changed ||= d !== 0; }
      if (changed) changedPixels++;
    }
  }
  return { mae: absolute / (a.width * a.height * 3), rmse: Math.sqrt(squared / (a.width * a.height * 3)), worstTile: Math.max(...sums.map((s, i) => s / counts[i])), edgeMae: edge / Math.max(1, edges), changedPixels, alphaMax };
}
export interface PairMeasurement { direct: PhotoMetrics | null; resized: PhotoMetrics | null; sameGeometry: boolean; alpha: boolean; returnedWidth: number | null; returnedHeight: number | null; refusal: BenchmarkFailure | null; ms: number; sampledRss: number }
export async function measurePhotoPair(reference: PhotoPixels, bytes: Uint8Array, mime: PhotoMime, signal: AbortSignal): Promise<PairMeasurement> {
  const start = performance.now(); let returned: PhotoPixels | undefined, resized: Buffer | undefined;
  const result: PairMeasurement = { direct: null, resized: null, sameGeometry: false, alpha: reference.channels === 4, returnedWidth: null, returnedHeight: null, refusal: null, ms: 0, sampledRss: 0 };
  try {
    await photoWork(signal, async window => {
      returned = await decodeBenchmarkPhoto(bytes, mime, window);
      result.returnedWidth = returned.width; result.returnedHeight = returned.height;
      result.sameGeometry = reference.width === returned.width && reference.height === returned.height;
      if (reference.channels !== returned.channels) throw new PhotoBenchmarkError("invalid");
      if (result.sameGeometry) result.direct = result.resized = ordinaryPhotoMetrics(reference, returned, window.check);
      else if (reference.width * returned.height === reference.height * returned.width && returned.width <= reference.width && returned.width * 2 >= reference.width && reference.channels === 3) {
        // Explicit experimental size-aware candidate ONLY. Never used by exact-geometry policies or M3.
        const image = sharp(returned.raw, { raw: { width: returned.width, height: returned.height, channels: 3 } }).timeout({ seconds: window.seconds() });
        try { resized = await image.resize(reference.width, reference.height, { fit: "fill", kernel: "lanczos3" }).raw().toBuffer(); window.check(); }
        finally { image.destroy(); }
        result.resized = ordinaryPhotoMetrics(reference, { ...reference, raw: resized! }, window.check);
      }
    });
  } catch (e) { result.refusal = e instanceof PhotoBenchmarkError ? e.reason : "invalid"; result.direct = result.resized = null; }
  finally { returned?.raw.fill(0); resized?.fill(0); result.ms = performance.now() - start; result.sampledRss = process.memoryUsage().rss; }
  return result;
}
export type CandidateId = "decoded-exact-v1" | "global-rgb-v1" | "local-rgb-v1" | "size-aware-local-v1";
export interface CandidatePolicy { id: CandidateId; global: number; tile: number; edge: number }
export function candidateAccepts(p: CandidatePolicy, m: PairMeasurement): boolean {
  if (!["decoded-exact-v1", "global-rgb-v1", "local-rgb-v1", "size-aware-local-v1"].includes(p.id)) return false;
  const metric = p.id === "size-aware-local-v1" ? m.resized : m.direct;
  if (m.refusal || !metric || metric.alphaMax !== 0) return false;
  if (p.id === "decoded-exact-v1") return metric.changedPixels === 0;
  return metric.mae <= p.global && metric.rmse <= p.global * 2 && (p.id === "global-rgb-v1" || metric.worstTile <= p.tile && metric.edgeMae <= p.edge);
}
