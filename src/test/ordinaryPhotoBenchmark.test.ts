// @vitest-environment node
import "./offlinePrototypeGuards";
import sharp from "sharp";
import { createHash } from "node:crypto";
import { acquirePhotoCapacity, releasePhotoCapacity } from "../application/photoCapacity";
import { IMAGE_COMPARISON } from "../application/imageComparison";
import { ORDINARY_PHOTO_SCENES, PHOTO_SIMULATIONS, makeOrdinaryReference, simulatedPhotoResponse, conditionDetailPoint } from "./ordinaryPhotoFixtures";
import { ordinaryPhotoMetrics, measurePhotoPair, candidateAccepts, photoWork, PHOTO_BENCHMARK_LIMITS, type PairMeasurement, type PhotoPixels, type CandidatePolicy } from "./ordinaryPhotoComparison";
import { calibratePhotoPolicies, calibrationLock, photoBenchmarkSummary, renderPhotoBenchmark, runPhotoSplit, benchmarkPlanHash, type BenchmarkRow, type SplitRun } from "./ordinaryPhotoBenchmark";
vi.mock("server-only", () => ({}));
vi.mock("../infrastructure/ebay/ebayClient", () => { throw Error("Provider construction forbidden."); });
vi.mock("../infrastructure/ebay/tokenCipher", () => { throw Error("Credential construction forbidden."); });
const signal = () => new AbortController().signal;
const pixels = (w = 64, h = 64, channels: 3 | 4 = 3): PhotoPixels => ({ width: w, height: h, channels, raw: Buffer.alloc(w * h * channels, 100) });
const metric = { mae: 0, rmse: 0, worstTile: 0, edgeMae: 0, changedPixels: 0, alphaMax: 0 };
const measurement = (override: Partial<PairMeasurement> = {}): PairMeasurement => ({ direct: { ...metric }, resized: { ...metric }, sameGeometry: true, alpha: false, returnedWidth: 640, returnedHeight: 960, refusal: null, ms: 1, sampledRss: 1, ...override });
const row = (expectedSameContent: boolean, m = measurement(), split: "calibration" | "validation" = "calibration"): BenchmarkRow => ({ scene: split + "-synthetic", split, sourceMime: "image/png", responseMime: "image/png", variant: expectedSameContent ? "identity" : "negative", expectedSameContent, sourceDigest: "a".repeat(64), derivativeDigest: "b".repeat(64), encodedBytes: 100, measurement: m });

it("has disjoint immutable calibration/validation inputs and orientations1–8, with no generated M3 marker", () => {
  const a = ORDINARY_PHOTO_SCENES.filter(s => s.split === "calibration"), b = ORDINARY_PHOTO_SCENES.filter(s => s.split === "validation");
  expect(a).toHaveLength(6); expect(b).toHaveLength(6); expect(new Set([...a,...b].map(s => s.seed)).size).toBe(12);
  expect(new Set([...a,...b].map(s => s.orientation))).toEqual(new Set([1,2,3,4,5,6,7,8]));
  for (const s of [...a,...b]) expect(Object.isFrozen(s)).toBe(true);
  expect(PHOTO_SIMULATIONS.some(s => s.id === "condition-mark-change" && !s.expectedSameContent)).toBe(true);
  expect(benchmarkPlanHash()).toMatch(/^[a-f0-9]{64}$/);
});
it("measures unrounded full pixels, local detail, edge and alpha, including partial tiles", () => {
  const a = pixels(65,33), b = pixels(65,33); expect(ordinaryPhotoMetrics(a,b,()=>{})).toEqual(metric);
  b.raw[b.raw.length - 1] = 101; const result = ordinaryPhotoMetrics(a,b,()=>{});
  expect(result.changedPixels).toBe(1); expect(result.mae).toBeCloseTo(1 / (65*33*3)); expect(result.worstTile).toBe(1/3); expect(result.edgeMae).toBeGreaterThan(0);
  const x = pixels(64,64,4), y = pixels(64,64,4); y.raw[3] = 102;
  expect(ordinaryPhotoMetrics(x,y,()=>{})).toMatchObject({ mae:0, changedPixels:1, alphaMax:2 });
});
it("bounds metric allocation and honors cancellation checks during traversal", () => {
  expect(() => ordinaryPhotoMetrics({ ...pixels(), width:1000000 },pixels(),()=>{})).toThrow();
  let checks=0; expect(() => ordinaryPhotoMetrics(pixels(),pixels(),()=>{if(++checks===3)throw Error("cancelled");})).toThrow("cancelled"); expect(checks).toBe(3);
});
it("does not confuse a low aggregate score with identical content", () => {
  const a=pixels(),b=pixels(); b.raw[0]=200; const metrics=ordinaryPhotoMetrics(a,b,()=>{}),m=measurement({direct:metrics,resized:metrics});
  expect(candidateAccepts({id:"decoded-exact-v1",global:0,tile:0,edge:0},m)).toBe(false);
  expect(candidateAccepts({id:"global-rgb-v1",global:1,tile:0,edge:0},m)).toBe(true);
});
it.each(["decoded-exact-v1","global-rgb-v1","local-rgb-v1","size-aware-local-v1"] as const)("%s refuses incomplete decode or changed alpha", id => {
  const p={id,global:8,tile:16,edge:8}; expect(candidateAccepts(p,measurement({refusal:"invalid"}))).toBe(false);
  expect(candidateAccepts(p,measurement({direct:{...metric,alphaMax:1},resized:{...metric,alphaMax:1}}))).toBe(false);
});
it("only the explicitly experimental size-aware rule can use resampled metrics", () => {
  const m=measurement({direct:null,sameGeometry:false});
  for(const id of ["decoded-exact-v1","global-rgb-v1","local-rgb-v1"] as const)expect(candidateAccepts({id,global:8,tile:16,edge:8},m)).toBe(false);
  expect(candidateAccepts({id:"size-aware-local-v1",global:.5,tile:1,edge:.5},m)).toBe(true);
  expect(candidateAccepts({id:"unknown",global:0,tile:0,edge:0} as unknown as CandidatePolicy,m)).toBe(false);
});
it("calibrates solely from calibration facts, freezes choices and rejects validation leakage", () => {
  const good=row(true),bad=row(false,measurement({direct:{...metric,mae:20,rmse:40,worstTile:30,edgeMae:20,changedPixels:200},resized:null}));
  const policies=calibratePhotoPolicies([good,bad]);expect(policies).toHaveLength(4); expect(Object.isFrozen(policies)).toBe(true);
  for(const p of policies)expect(Object.isFrozen(p)).toBe(true);
  expect(()=>calibratePhotoPolicies([row(true,measurement(),"validation")])).toThrow("Calibration partition required");
  expect(calibratePhotoPolicies([good,bad])).toEqual(policies);
});
it("does not allow a changed calibration lock to be reported as held-out validation", () => {
  const run:SplitRun={split:"calibration",rows:[row(true)],gallery:[],elapsedMs:1,startingRss:1,endingRss:1,maxSampledRss:1,maxEncodedBytes:100,maxRawPairBytes:100,originalsUnchanged:true};
  const lock=calibrationLock(run);expect(()=>photoBenchmarkSummary(run,{...run,split:"validation",rows:[row(true,measurement(),"validation")]},{...lock,planHash:"wrong"})).toThrow();
});
it("keeps both borrowed capacities until cancelled work actually settles", async () => {
  const controller=new AbortController();let release!:()=>void;const wait=new Promise<void>(r=>{release=r;});
  const a=photoWork(controller.signal,async()=>{await wait;}),b=photoWork(controller.signal,async()=>{await wait;});
  const settled=Promise.allSettled([a,b]);controller.abort();expect(()=>acquirePhotoCapacity()).toThrow();release();
  expect((await settled).every(r=>r.status==="rejected")).toBe(true);const lease=acquirePhotoCapacity();releasePhotoCapacity(lease);
});
it("expired work is refused after settlement without starting a fresh deadline", async () => {
  let finish!:()=>void;const pending=photoWork(signal(),async()=>{await new Promise<void>(r=>{finish=r;});},5);
  const result=pending.then(()=>"unexpected",()=>"refused");await new Promise(r=>setTimeout(r,15));const other=acquirePhotoCapacity();expect(()=>acquirePhotoCapacity()).toThrow();releasePhotoCapacity(other);finish();expect(await result).toBe("refused");
});
it.each(ORDINARY_PHOTO_SCENES.filter(s=>s.mime==="image/jpeg"))("reuses the accepted derivative for $id, including orientation normalization and preserved original",async scene=>{
  const ref=await makeOrdinaryReference(scene,signal());
  try{expect(ref.originalUnchanged).toBe(true);expect(ref.decoded.width).toBe(scene.orientation>=5?scene.height:scene.width);expect(ref.decoded.height).toBe(scene.orientation>=5?scene.width:scene.height);
    expect(createHash("sha256").update(ref.bytes).digest("hex")).toBe(ref.derivativeDigest);expect(ref.sourceDigest).not.toBe(ref.derivativeDigest);
    const p=conditionDetailPoint(scene,ref.decoded);expect(p.x).toBeGreaterThan(32);expect(p.y).toBeGreaterThan(32);
    expect((await measurePhotoPair(ref.decoded,ref.bytes,ref.mime,signal())).direct?.changedPixels).toBe(0);
  }finally{ref.bytes.fill(0);ref.decoded.raw.fill(0);}
},15000);
it("preserves transparent PNG comparisons and rejects a flattened version without hiding the channel mismatch",async()=>{
  const scene=ORDINARY_PHOTO_SCENES.find(s=>s.id==="val-alpha")!,ref=await makeOrdinaryReference(scene,signal());
  try{expect(ref.decoded.channels).toBe(4);expect((await measurePhotoPair(ref.decoded,ref.bytes,ref.mime,signal())).direct?.alphaMax).toBe(0);
    const flat=await simulatedPhotoResponse(scene,ref,"flatten-alpha",signal());try{expect((await measurePhotoPair(ref.decoded,flat.bytes,flat.mime,signal())).refusal).toBe("invalid");}finally{flat.bytes.fill(0);}
  }finally{ref.bytes.fill(0);ref.decoded.raw.fill(0);}
});
it.each(["corrupt","truncated","rotate180","mirror","condition-mark-change"])("does not call a %s simulation exact-identical",async variant=>{
  const scene=ORDINARY_PHOTO_SCENES[0],ref=await makeOrdinaryReference(scene,signal());
  try{const response=await simulatedPhotoResponse(scene,ref,variant,signal());try{const m=await measurePhotoPair(ref.decoded,response.bytes,response.mime,signal());expect(candidateAccepts({id:"decoded-exact-v1",global:0,tile:0,edge:0},m)).toBe(false);}finally{response.bytes.fill(0);}}
  finally{ref.bytes.fill(0);ref.decoded.raw.fill(0);}
});
it("rejects oversized encoded input and out-of-profile dimensions before broad native decoding",async()=>{
  const ref=pixels(640,960);expect((await measurePhotoPair(ref,Buffer.alloc(PHOTO_BENCHMARK_LIMITS.encoded+1),"image/png",signal())).refusal).toBe("bounds");
  const image=await sharp({create:{width:1100,height:500,channels:3,background:"#123456"}}).png().toBuffer();expect((await measurePhotoPair(ref,image,"image/png",signal())).refusal).toBe("bounds");
  const small=await sharp({create:{width:334,height:400,channels:3,background:"#123456"}}).png().toBuffer();expect((await measurePhotoPair(ref,small,"image/png",signal())).refusal).not.toBeNull();ref.raw.fill(0);
});
it("runs the disjoint held-out partition without invoking a policy calibration or production path",async()=>{
  const run=await runPhotoSplit("validation",AbortSignal.timeout(90_000),false);
  expect(run.rows).toHaveLength(91);expect(run.rows.every(r=>r.split==="validation")).toBe(true);expect(run.originalsUnchanged).toBe(true);expect(run.maxEncodedBytes).toBeLessThanOrEqual(PHOTO_BENCHMARK_LIMITS.encoded);
  expect(run.gallery).toEqual([]);expect(()=>calibratePhotoPolicies(run.rows)).toThrow();
},100000);
it("escapes report text and keeps CSP/network and real-permission boundaries explicit",()=>{
  const run:SplitRun={split:"calibration",rows:[row(true)],gallery:[],elapsedMs:1,startingRss:1,endingRss:1,maxSampledRss:1,maxEncodedBytes:100,maxRawPairBytes:100,originalsUnchanged:true};
  const validation={...run,split:"validation" as const,rows:[row(true,measurement(),"validation")]},summary=photoBenchmarkSummary(run,validation,calibrationLock(run));summary.phases[0].rows[0].scene="<script>alert(1)</script>";
  const page=renderPhotoBenchmark(summary,[]);expect(page).not.toContain("<script>");expect(page).toContain("&lt;script&gt;");expect(page).toContain("default-src 'none'");expect(summary.permissions).toEqual({providerRequests:0,realAdmission:false,associated:false,inventoryWrites:false,normalTransport:false});
  expect(IMAGE_COMPARISON).toMatchObject({width:500,height:600,mae:8,rmse:16,tileMae:22,anchorDelta:10,markerMargin:72});
});
