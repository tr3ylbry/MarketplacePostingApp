// @vitest-environment node
import { createHash } from "node:crypto";
import { deflateSync } from "node:zlib";
import sharp from "sharp";
import { assertOfflineGuards } from "../../test/offlinePrototypeGuards";
import { acquirePhotoCapacity, releasePhotoCapacity } from "../../application/photoCapacity";
import { ORDINARY_PHOTO_SCENES, makeOrdinaryReference, simulatedPhotoResponse } from "../../test/ordinaryPhotoFixtures";
import { extraPng, mapPng, solidPng } from "../../test/photoPrivacyFixtures";
import { compareOrdinaryRgb, ORDINARY_RGB_POLICY, ORDINARY_RGB_RECIPE } from "./ordinaryRgbComparison";

vi.mock("server-only", () => ({}));
const signal = () => new AbortController().signal;
const window = () => ({ wallUntil: Date.now() + 15_000, monoUntil: performance.now() + 15_000 });
const png = (bytes: Buffer) => ({ bytes, mime: "image/png" as const });
type Photo = Omit<Parameters<typeof compareOrdinaryRgb>[0], "digest">;
const reference = (photo: Photo) => ({ ...photo, digest: createHash("sha256").update(photo.bytes).digest("hex") });
let sample: Buffer;
beforeAll(async () => { sample = await solidPng(); });
afterAll(() => { sample?.fill(0); });

async function compare(before: Photo, after: Photo) {
  const capacity = acquirePhotoCapacity();
  try { return await compareOrdinaryRgb(reference(before), after, window(), signal(), capacity); }
  finally { releasePhotoCapacity(capacity); }
}

it("uses no networking, providers, database or private configuration", assertOfflineGuards);

it.each(ORDINARY_PHOTO_SCENES.filter(scene => scene.mime === "image/jpeg"))(
  "accepts the exact upright derivative for source EXIF orientation $orientation, including lossless re-encoding",
  async scene => {
    const ref = await makeOrdinaryReference(scene, signal());
    try {
      expect(ref.originalUnchanged).toBe(true);
      expect(ref.decoded.width).toBe(scene.orientation >= 5 ? scene.height : scene.width);
      expect(ref.decoded.height).toBe(scene.orientation >= 5 ? scene.width : scene.height);
      const rewrapped = await sharp(ref.decoded.raw, { raw: { width: ref.decoded.width, height: ref.decoded.height, channels: 3 } }).png().toBuffer();
      try {
        expect(ref.bytes.equals(rewrapped)).toBe(false);
        expect(await compare(ref, ref)).toEqual({ recipe: ORDINARY_RGB_RECIPE, verdict: "match", reason: "matched" });
        expect((await compare(ref, png(rewrapped))).verdict).toBe("match");
        expect(reference(ref).digest).toBe(ref.derivativeDigest);
      } finally { rewrapped.fill(0); }
    } finally { ref.bytes.fill(0); ref.decoded.raw.fill(0); }
  },
);

it("accepts the exact encoded byte cap and refuses one byte over in either input", async () => {
  // Stored DEFLATE blocks leave just enough room for one legal, bounded comment.
  const base = await sharp({ create: { width: 600, height: 570, channels: 3, background: "#386480" } }).png({ compressionLevel: 0 }).toBuffer();
  const cap = ORDINARY_RGB_POLICY.encodedBytes;
  const comment = Buffer.alloc(cap - base.length - 12, 65);
  comment.write("Comment\0");
  const exact = extraPng(base, "tEXt", comment);
  const over = extraPng(base, "tEXt", Buffer.concat([comment, Buffer.from("A")]));
  expect(exact).toHaveLength(cap);
  expect(over).toHaveLength(cap + 1);
  expect((await compare(png(exact), png(base))).verdict).toBe("match");
  expect((await compare(png(over), png(base))).reason).toBe("unsupported");
  expect((await compare(png(base), png(over))).reason).toBe("unsupported");
});

it("accepts exactly 1024×1024 and the exact 500-pixel minimum", async () => {
  const maximum = png(await solidPng(1024, 1024)), minimum = png(await solidPng(499, 500));
  expect((await compare(maximum, maximum)).verdict).toBe("match");
  expect((await compare(minimum, minimum)).verdict).toBe("match");
});

it.each([[1024, 1025], [1025, 500], [499, 499], [334, 400], [600, 500]])(
  "refuses unsupported or different %i×%i geometry before any native decode",
  async (width, height) => {
    const other = png(await solidPng(width, height));
    const metadata = vi.spyOn(sharp.prototype, "metadata");
    try {
      const result = await compare(png(sample), other);
      expect(result.verdict).toBe("refused");
      expect(metadata).not.toHaveBeenCalled();
    } finally { metadata.mockRestore(); }
  },
);

it.each(["reencode80", "resize75", "crop-fill", "rotate180", "mirror", "color-cast", "condition-mark-change", "missing-detail", "unrelated"])(
  "refuses %s without geometry or color correction, alignment or tolerance",
  async variant => {
    const scene = ORDINARY_PHOTO_SCENES.find(s => s.id === "val-camera")!;
    const ref = await makeOrdinaryReference(scene, signal());
    try {
      const returned = await simulatedPhotoResponse(scene, ref, variant, signal());
      try { expect((await compare(ref, returned)).verdict).toBe("refused"); }
      finally { returned.bytes.fill(0); }
    } finally { ref.bytes.fill(0); ref.decoded.raw.fill(0); }
  },
);

it("refuses a single changed RGB channel", async () => {
  const raw = await sharp(sample).raw().toBuffer();
  raw[raw.length - 1]++;
  const modified = png(await sharp(raw, { raw: { width: 500, height: 600, channels: 3 } }).png().toBuffer());
  expect((await compare(png(sample), modified)).reason).toBe("pixels");
});

it.each(["rgba", "transparent-key", "grayscale", "rgb16", "profile", "orientation", "animation", "truncated", "wrong-mime"])(
  "refuses %s even when the two encoded byte sequences match",
  async kind => {
    let bytes = sample, mime: Photo["mime"] = "image/png";
    if (kind === "rgba") bytes = await sharp(sample).ensureAlpha().png().toBuffer();
    if (kind === "transparent-key") bytes = extraPng(sample, "tRNS", Buffer.from([0, 0x44, 0, 0x66, 0, 0x88]));
    if (kind === "grayscale") bytes = await sharp(sample).toColourspace("b-w").png().toBuffer();
    if (kind === "rgb16") bytes = await sharp(sample).toColourspace("rgb16").png().toBuffer();
    if (kind === "profile") { bytes = await sharp(sample).withIccProfile("srgb").jpeg().toBuffer(); mime = "image/jpeg"; }
    if (kind === "orientation") { bytes = await sharp(sample).withExif({ IFD0: { Orientation: "6" } }).jpeg().toBuffer(); mime = "image/jpeg"; }
    if (kind === "animation") bytes = extraPng(sample, "acTL", Buffer.from([0, 0, 0, 2, 0, 0, 0, 0]));
    if (kind === "truncated") bytes = sample.subarray(0, -12);
    if (kind === "wrong-mime") mime = "image/jpeg";
    expect((await compare({ bytes, mime }, { bytes, mime })).verdict).toBe("refused");
  },
);

it("performs full decode even for matching bytes and plausible headers with corrupt pixel data", async () => {
  const corrupt = mapPng(sample, (type, data) => type === "IDAT" ? deflateSync(Buffer.alloc(30)) : data);
  expect(await sharp(corrupt).metadata()).toMatchObject({ width: 500, height: 600, channels: 3 });
  expect((await compare(png(corrupt), png(corrupt))).reason).toBe("decode");
});

it("refuses a wrong derivative digest before decoding an otherwise identical pair", async () => {
  const capacity = acquirePhotoCapacity();
  try {
    const result = await compareOrdinaryRgb({ ...png(sample), digest: "a".repeat(64) }, png(sample), window(), signal(), capacity);
    expect(result.reason).toBe("reference");
  } finally { releasePhotoCapacity(capacity); }
});

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>(done => { resolve = done; });
  return { promise, resolve };
}

it.each(["cancelled", "wall", "monotonic"])("discards late native output after %s and retains capacity until settlement", async kind => {
  const reached = deferred<void>(), decoded = deferred<{ data: Buffer; info: { width: number; height: number; channels: number } }>();
  const original = Buffer.from(sample), raw = Buffer.alloc(500 * 600 * 3, 73);
  const capacity = acquirePhotoCapacity(), other = acquirePhotoCapacity(), controller = new AbortController(), deadline = window();
  const operation = vi.spyOn(sharp.prototype, "toBuffer").mockImplementationOnce(() => { reached.resolve(); return decoded.promise as never; });
  let clock: { mockRestore(): void } | undefined;
  let settled = false;
  const pending = compareOrdinaryRgb(reference(png(sample)), png(sample), deadline, controller.signal, capacity).then(value => { settled = true; return value; });
  try {
    await reached.promise;
    if (kind === "cancelled") controller.abort();
    if (kind === "wall") clock = vi.spyOn(Date, "now").mockReturnValue(deadline.wallUntil);
    if (kind === "monotonic") clock = vi.spyOn(performance, "now").mockReturnValue(deadline.monoUntil);
    releasePhotoCapacity(capacity);
    expect(settled).toBe(false);
    expect(() => acquirePhotoCapacity()).toThrow();
    decoded.resolve({ data: raw, info: { width: 500, height: 600, channels: 3 } });
    expect((await pending).reason).toBe(kind === "cancelled" ? "cancelled" : "deadline");
    expect(raw.every(n => n === 0)).toBe(true);
    expect(sample.equals(original)).toBe(true);
    expect(operation).toHaveBeenCalledTimes(1);
    const free = acquirePhotoCapacity();
    releasePhotoCapacity(free);
  } finally {
    decoded.resolve({ data: raw, info: { width: 500, height: 600, channels: 3 } });
    await pending;
    clock?.mockRestore();
    operation.mockRestore();
    releasePhotoCapacity(capacity);
    releasePhotoCapacity(other);
  }
});
