import sharp from "sharp";
import { createHash } from "node:crypto";
import { PHOTO_RECIPE } from "../infrastructure/storage/photoDerivative/transformPhoto";
import { ORDINARY_PHOTO_SCENES, PHOTO_SIMULATIONS, makeOrdinaryReference, simulatedPhotoResponse, conditionDetailPoint, type PhotoScene } from "./ordinaryPhotoFixtures";
import { PHOTO_BENCHMARK_LIMITS, measurePhotoPair, candidateAccepts, photoWork, decodeBenchmarkPhoto, type CandidatePolicy, type PairMeasurement } from "./ordinaryPhotoComparison";

export const ORDINARY_BENCHMARK_PLAN = Object.freeze({ version: "ordinary-photo-benchmark-v1", limits: PHOTO_BENCHMARK_LIMITS,
  scenes: ORDINARY_PHOTO_SCENES, simulations: PHOTO_SIMULATIONS,
  globalGrid: Object.freeze([0.5, 1, 2, 4, 8]), tileGrid: Object.freeze([1, 2, 4, 8, 16]), edgeGrid: Object.freeze([0.5, 1, 2, 4, 8]),
  selection: "calibration only: minimize false accepts, then false refusals, then original ascending grid order; never retune on validation",
  fallback: "approximate candidates require zero validation false accepts; otherwise discuss decoded-exact only, with its measured refusals and no production permission",
});
export const benchmarkPlanHash = () => createHash("sha256").update(JSON.stringify(ORDINARY_BENCHMARK_PLAN)).digest("hex");
export interface BenchmarkRow { scene: string; split: PhotoScene["split"]; sourceMime: string; responseMime: string; variant: string; expectedSameContent: boolean; sourceDigest: string; derivativeDigest: string; encodedBytes: number; measurement: PairMeasurement }
export interface Gallery { scene: string; variant: string; reference: string; returned: string; referenceDetail: string | null; returnedDetail: string | null }
export interface SplitRun { split: PhotoScene["split"]; rows: BenchmarkRow[]; gallery: Gallery[]; elapsedMs: number; startingRss: number; endingRss: number; maxSampledRss: number; maxEncodedBytes: number; maxRawPairBytes: number; originalsUnchanged: boolean }
const dataUrl = (b: Buffer, mime = "image/png") => "data:" + mime + ";base64," + b.toString("base64");
async function thumbnail(bytes: Buffer, alpha: boolean, signal: AbortSignal) {
  return photoWork(signal, async w => { const image = sharp(bytes, { failOn: "warning", limitInputPixels: PHOTO_BENCHMARK_LIMITS.pixels }).timeout({ seconds: w.seconds() });
    try { const sized = image.resize({ width: 240, height: 180, fit: "inside", withoutEnlargement: true });
      const out = await (alpha ? sized.png({compressionLevel:9}) : sized.jpeg({quality:90,chromaSubsampling:"4:4:4"})).toBuffer(); w.check(); return dataUrl(out,alpha?"image/png":"image/jpeg"); } finally { image.destroy(); }
  });
}
async function details(scene: PhotoScene, reference: Awaited<ReturnType<typeof makeOrdinaryReference>>, bytes: Buffer, mime: "image/jpeg" | "image/png", signal: AbortSignal) {
  return photoWork(signal, async w => {
    const returned = await decodeBenchmarkPhoto(bytes, mime, w), p = reference.decoded;
    try {
      if (p.width !== returned.width || p.height !== returned.height) return [null, null];
      const images: string[] = [];
      for (const source of [p, returned]) {
        const image = sharp(source.raw, { raw: { width: source.width, height: source.height, channels: source.channels } }).timeout({ seconds: w.seconds() });
        const point = conditionDetailPoint(scene, p);
        try { const png = await image.extract({ left: point.x - 32, top: point.y - 32, width: 64, height: 64 }).resize(192, 192, { kernel: "nearest" }).png().toBuffer(); images.push(dataUrl(png)); w.check(); }
        finally { image.destroy(); }
      }
      return images;
    } finally { returned.raw.fill(0); }
  });
}
export async function runPhotoSplit(split: PhotoScene["split"], signal: AbortSignal, previews = true): Promise<SplitRun> {
  const start = performance.now(), rows: BenchmarkRow[] = [], gallery: Gallery[] = [], startingRss = process.memoryUsage().rss;
  let maxSampledRss = startingRss, maxEncodedBytes = 0, maxRawPairBytes = 0;
  for (const scene of ORDINARY_PHOTO_SCENES.filter(s => s.split === split)) {
    if (signal.aborted) throw Error("Offline benchmark cancelled.");
    const reference = await makeOrdinaryReference(scene, signal), before = createHash("sha256").update(reference.bytes).digest("hex");
    try {
      for (const variant of PHOTO_SIMULATIONS) {
        if (variant.id === "flatten-alpha" && !scene.alpha) continue;
        const response = await simulatedPhotoResponse(scene, reference, variant.id, signal);
        try {
          const measurement = await measurePhotoPair(reference.decoded, response.bytes, response.mime, signal);
          if (measurement.refusal === "deadline" || measurement.refusal === "cancelled" || measurement.refusal === "busy") throw Error("Offline benchmark work did not settle within its eligibility window.");
          rows.push({ scene: scene.id, split, sourceMime: scene.mime, responseMime: response.mime, variant: variant.id, expectedSameContent: variant.expectedSameContent,
            sourceDigest: reference.sourceDigest, derivativeDigest: reference.derivativeDigest, encodedBytes: response.bytes.length, measurement });
          maxSampledRss = Math.max(maxSampledRss, measurement.sampledRss); maxEncodedBytes = Math.max(maxEncodedBytes, reference.bytes.length, response.bytes.length);
          maxRawPairBytes = Math.max(maxRawPairBytes, reference.decoded.raw.length + (measurement.returnedWidth ?? 0) * (measurement.returnedHeight ?? 0) * reference.decoded.channels);
          if (previews && ["identity", "reencode90", "condition-mark-change", "missing-detail", "crop-fill"].includes(variant.id)) {
            const detail = variant.id === "condition-mark-change" || variant.id === "missing-detail" ? await details(scene, reference, response.bytes, response.mime, signal) : [null, null];
            gallery.push({ scene: scene.id, variant: variant.id, reference: await thumbnail(reference.bytes, reference.decoded.channels===4, signal), returned: await thumbnail(response.bytes, reference.decoded.channels===4, signal), referenceDetail: detail[0], returnedDetail: detail[1] });
          }
        } finally { response.bytes.fill(0); }
      }
      if (createHash("sha256").update(reference.bytes).digest("hex") !== before) throw Error("Generated reference changed.");
    } finally { reference.bytes.fill(0); reference.decoded.raw.fill(0); }
  }
  return { split, rows, gallery, elapsedMs: performance.now() - start, startingRss, endingRss: process.memoryUsage().rss, maxSampledRss, maxEncodedBytes, maxRawPairBytes, originalsUnchanged: true };
}
export function confusion(rows: readonly BenchmarkRow[], policy: CandidatePolicy) {
  let trueAccepts = 0, trueRefusals = 0, falseAccepts = 0, falseRefusals = 0;
  for (const row of rows) {
    const accepts = candidateAccepts(policy, row.measurement);
    if (row.expectedSameContent) { if (accepts) trueAccepts++; else falseRefusals++; }
    else if (accepts) falseAccepts++; else trueRefusals++;
  }
  return { trueAccepts, trueRefusals, falseAccepts, falseRefusals, positives: trueAccepts + falseRefusals, negatives: trueRefusals + falseAccepts };
}
export function calibratePhotoPolicies(rows: readonly BenchmarkRow[]): readonly CandidatePolicy[] {
  if (!rows.length || rows.some(r => r.split !== "calibration")) throw Error("Calibration partition required.");
  const policies: CandidatePolicy[] = [{ id: "decoded-exact-v1", global: 0, tile: 0, edge: 0 }];
  for (const id of ["global-rgb-v1", "local-rgb-v1", "size-aware-local-v1"] as const) {
    const grid: CandidatePolicy[] = [];
    for (const global of ORDINARY_BENCHMARK_PLAN.globalGrid) for (const tile of id === "global-rgb-v1" ? [0] : ORDINARY_BENCHMARK_PLAN.tileGrid) for (const edge of id === "global-rgb-v1" ? [0] : ORDINARY_BENCHMARK_PLAN.edgeGrid) grid.push({ id, global, tile, edge });
    grid.sort((a, b) => { const x = confusion(rows, a), y = confusion(rows, b); return x.falseAccepts - y.falseAccepts || x.falseRefusals - y.falseRefusals; });
    policies.push(Object.freeze(grid[0]));
  }
  return Object.freeze(policies.map(p => Object.freeze(p)));
}
export function calibrationLock(run: SplitRun) {
  const policies = calibratePhotoPolicies(run.rows);
  const facts = run.rows.map(({ scene, variant, expectedSameContent, measurement }) => ({ scene, variant, expectedSameContent, direct: measurement.direct, resized: measurement.resized, refusal: measurement.refusal }));
  return Object.freeze({ version: ORDINARY_BENCHMARK_PLAN.version, planHash: benchmarkPlanHash(), calibrationFactsHash: createHash("sha256").update(JSON.stringify(facts)).digest("hex"), policies });
}
export function photoBenchmarkSummary(calibration: SplitRun, validation: SplitRun, lock: ReturnType<typeof calibrationLock>) {
  if (calibration.split !== "calibration" || validation.split !== "validation" || JSON.stringify(calibrationLock(calibration)) !== JSON.stringify(lock)) throw Error("Frozen calibration binding mismatch.");
  const policies = lock.policies.map(policy => ({ policy, calibration: confusion(calibration.rows, policy), validation: confusion(validation.rows, policy),
    validationFalseAccepts: validation.rows.filter(r => !r.expectedSameContent && candidateAccepts(policy, r.measurement)).map(r => r.scene + "/" + r.variant) }));
  return { version: ORDINARY_BENCHMARK_PLAN.version, baseline: "9be79179c19220377cc57df6b97d74751353c768", plan: ORDINARY_BENCHMARK_PLAN, lock,
    runtime: { node: process.version, platform: process.platform, arch: process.arch, sharp: sharp.versions }, derivativeRecipe: PHOTO_RECIPE,
    policies, phases: [calibration, validation].map(({ gallery, ...run }) => { void gallery; return run; }),
    observation: "All images/transformations are generated simulations, not observed eBay behavior. No real acceptance or permission.",
    permissions: { providerRequests: 0, realAdmission: false, associated: false, inventoryWrites: false, normalTransport: false },
    resourceNote: "RSS is sampled, process-wide and includes native caches; pair raw-byte accounting excludes codecs, copies, resize buffers and runtime overhead. Not a memory ceiling or native-preemption proof." };
}
const html = (value: unknown) => String(value).replace(/[&<>"']/g, c => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" })[c]!);
export function renderPhotoBenchmark(summary: ReturnType<typeof photoBenchmarkSummary>, gallery: readonly Gallery[]) {
  const policyRows = summary.policies.map(p => `<tr><th>${html(p.policy.id)}</th><td>${html(JSON.stringify(p.policy))}</td><td>${p.calibration.falseAccepts}/${p.calibration.negatives}</td><td>${p.calibration.falseRefusals}/${p.calibration.positives}</td><td>${p.validation.falseAccepts}/${p.validation.negatives}</td><td>${p.validation.falseRefusals}/${p.validation.positives}</td></tr>`).join("\n");
  const images = gallery.map(g => `<article><h3>${html(g.scene)} · ${html(g.variant)}</h3><div class="pair"><figure><img alt="Generated accepted derivative" src="${html(g.reference)}"><figcaption>Reference derivative</figcaption></figure><figure><img alt="Generated simulated returned image" src="${html(g.returned)}"><figcaption>Simulated response</figcaption></figure></div>${g.referenceDetail ? `<div class="pair detail"><figure><img alt="Reference condition-detail enlargement" src="${html(g.referenceDetail)}"><figcaption>Reference detail ×3</figcaption></figure><figure><img alt="Changed condition-detail enlargement" src="${html(g.returnedDetail)}"><figcaption>Response detail ×3</figcaption></figure></div>` : ""}</article>`).join("\n");
  const rows = summary.phases.flatMap(p => p.rows).map(r => `<tr><th>${html(r.scene)}/${html(r.variant)}</th><td>${r.expectedSameContent ? "same-content simulation" : "negative control"}</td><td>${r.measurement.returnedWidth ?? "unavailable"}×${r.measurement.returnedHeight ?? "unavailable"}</td><td>${r.measurement.direct?.mae.toFixed(4) ?? "unavailable"}</td><td>${r.measurement.direct?.worstTile.toFixed(4) ?? "unavailable"}</td><td>${html(r.measurement.refusal ?? "decoded")}</td>${summary.policies.map(p => `<td>${candidateAccepts(p.policy, r.measurement) ? "accept" : "refuse"}</td>`).join("")}</tr>`).join("\n");
  return `<!doctype html><html lang="en"><meta charset="utf-8"><meta name="viewport" content="width=device-width"><meta http-equiv="Content-Security-Policy" content="default-src 'none'; img-src data:; style-src 'unsafe-inline'"><title>Offline ordinary-photo policy comparison</title>
<style>body{font:16px/1.55 system-ui;margin:2rem;max-width:1400px;color:#18232c;background:#f8fafb}h1,h2,h3{line-height:1.2}.notice{border-left:5px solid #a34c00;padding:1rem;background:#fff2db}.scroll{overflow:auto}table{border-collapse:collapse;background:white;margin:1rem 0}td,th{padding:.6rem;text-align:left;border:1px solid #b5c2cb}article{border:1px solid #b5c2cb;padding:1rem;margin:1rem 0;background:white;break-inside:avoid}.pair{display:flex;flex-wrap:wrap;gap:1rem}figure{margin:0}img{width:240px;height:180px;object-fit:contain;background:repeating-conic-gradient(#ddd 0% 25%,white 0% 50%) 0/16px 16px}.detail img{width:192px;height:192px;image-rendering:pixelated}code{overflow-wrap:anywhere}</style>
<h1>Ordinary listing-photo comparison: offline evidence</h1><p class="notice"><strong>Generated product illustrations only.</strong> Every transformation is a simulation, not eBay behavior. This report does not approve RA1–RA5, real admission or an experiment. Frozen M3 remains unchanged. Rows share twelve base scenes and are not independent photographs.</p>
<p>Plan <code>${summary.lock.planHash}</code>. Calibration is completed and locked before held-out scenes are generated. Parameters never use validation outcomes. Counts below are observed controls, not population error rates.</p>
<h2>Measured candidate comparison</h2><div class="scroll"><table><thead><tr><th>Candidate</th><th>Calibration-only parameters</th><th>Calibration false accepts</th><th>Calibration false refusals</th><th>Validation false accepts</th><th>Validation false refusals</th></tr></thead><tbody>${policyRows}</tbody></table></div>
<p>Global = MAE ceiling, RMSE ≤2×global. Local candidates additionally cap worst32×32 RGB tile and mean edge difference. Exact compares every decoded channel. Alpha must match exactly. The size-aware candidate alone evaluates a fixed full-frame resampling simulation; no search, crop/rotation alignment or M3 relaxation. Low error does not prove provenance or identity.</p>
<h2>Resource observations</h2><pre>${html(JSON.stringify(summary.phases.map(({ rows, ...r }) => { void rows; return r; }), null, 2))}</pre><p>${html(summary.resourceNote)}</p>
<h2>Generated visual comparisons</h2><p>RGB thumbnails use JPEG90; transparent thumbnails use PNG. Thumbnails and ×3 nearest-neighbor PNG detail enlargements are display-only; decisions use unrounded full-resolution metrics.</p>${images}
<h2>All cases</h2><div class="scroll"><table><thead><tr><th>Case</th><th>Declared truth</th><th>Decoded dimensions</th><th>RGB MAE</th><th>Worst tile</th><th>Decode result</th>${summary.policies.map(p => `<th>${html(p.policy.id)}</th>`).join("")}</tr></thead><tbody>${rows}</tbody></table></div></html>\n`;
}
