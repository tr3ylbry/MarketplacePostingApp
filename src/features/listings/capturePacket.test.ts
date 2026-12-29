// @vitest-environment node
import { MAX_IMAGE_BYTES } from "../../domain/listingImage";
import {
  inspectPhotos, MAX_BYTES, MAX_FILES, MAX_LABEL, MAX_TOTAL_BYTES, packPhotos, unpackPhotos,
} from "../../../public/capture/packet.mjs";

const jpeg = Uint8Array.of(255, 216, 255, 224, 0, 1);
const png = Uint8Array.of(137, 80, 78, 71, 13, 10, 26, 10);
const photo = (data: BlobPart, type = "image/jpeg") => new File([data], "../private-name.HEIC", { type });
const ftyp = (major: string, compatible: string) => new Blob([
  Uint8Array.of(0, 0, 0, 20), "ftyp", major, new Uint8Array(4), compatible,
]);

// Independently frame inputs so malformed cases do not rely on the writer.
function packet(header: BlobPart, data: BlobPart = jpeg, version = 1, length = new Blob([header]).size) {
  const prefix = new Uint8Array(2);
  new DataView(prefix.buffer).setUint16(0, length);
  return new File(["LSPHOTOS", String(version), "\n", prefix, header, data], "sample.lsphotos");
}
const manifest = (sizes: unknown, label = "Desk") => JSON.stringify({ label, sizes });

it("round trips original bytes, order and Unicode labels without sharing source filenames", async () => {
  const originals = [
    photo(jpeg), photo(png, "image/png"), photo("RIFF1234WEBP", "image/webp"),
    photo(ftyp("heic", "mif1"), ""), photo(ftyp("mif1", "heic"), "image/heif"),
    photo(ftyp("mif1", "miaf"), "image/heif"),
  ];
  const packed = await packPhotos("  Guitar & amp 🎸  ", originals);
  expect(packed.name).toMatch(/^listing-Guitar-amp-\d+\.lsphotos$/);
  expect(packed.type).toBe("application/octet-stream");
  expect(await packed.text()).not.toContain("private-name");
  const { label, files } = await unpackPhotos(packed);
  expect(label).toBe("Guitar & amp 🎸");
  expect(files.map(file => file.name)).toEqual([
    "photo-01.jpg", "photo-02.png", "photo-03.webp", "photo-04.heic", "photo-05.heic", "photo-06.heif",
  ]);
  expect(files.map(file => file.type)).toEqual([
    "image/jpeg", "image/png", "image/webp", "image/heic", "image/heic", "image/heif",
  ]);
  for (const [index, file] of files.entries()) {
    expect(await file.arrayBuffer()).toEqual(await originals[index].arrayBuffer());
  }
});

it("snapshots the selected order while validation is pending", async () => {
  const selection = [photo(jpeg), photo(png, "image/png")];
  const packing = packPhotos("Desk", selection);
  selection.reverse();
  const { files } = await unpackPhotos(await packing);
  expect(files.map(file => file.type)).toEqual(["image/jpeg", "image/png"]);
});

it.each(["image/heic", "image/heif"])("normalizes JPEG bytes delivered as %s by a phone picker", async type => {
  const { files } = await unpackPhotos(await packPhotos("Desk", [photo(jpeg, type)]));
  expect(files[0].name).toBe("photo-01.jpg");
  expect(files[0].type).toBe("image/jpeg");
  expect(await files[0].arrayBuffer()).toEqual(jpeg.buffer);
});

it("accepts the exact label, count and byte limits while reading only bounded slices", async () => {
  expect(MAX_BYTES).toBe(MAX_IMAGE_BYTES);
  expect([MAX_FILES, MAX_LABEL, MAX_TOTAL_BYTES]).toEqual([10, 80, 50 * 1024 * 1024]);
  const full = photo(new Blob([jpeg, new Uint8Array(MAX_BYTES - jpeg.length)]));
  const half = photo(full.slice(0, MAX_BYTES / 2));
  const originals = Array<File>(MAX_FILES).fill(half);
  const read = Blob.prototype.arrayBuffer;
  const lengths: number[] = [];
  const spy = vi.spyOn(Blob.prototype, "arrayBuffer").mockImplementation(function (this: Blob) {
    lengths.push(this.size);
    return read.call(this);
  });
  try {
    await inspectPhotos([full]);
    const packed = await packPhotos("琴".repeat(MAX_LABEL), originals);
    expect(packed.name).toMatch(/^listing-photos-\d+\.lsphotos$/);
    const imported = await unpackPhotos(packed);
    expect(imported.files).toHaveLength(MAX_FILES);
    expect(imported.files.reduce((sum, file) => sum + file.size, 0)).toBe(MAX_TOTAL_BYTES);
    expect(lengths.length).toBeGreaterThan(0);
    expect(Math.max(...lengths)).toBeLessThanOrEqual(1024);
    lengths.length = 0;
    originals[0] = photo(new Blob([half, "x"]));
    await expect(packPhotos("Desk", originals)).rejects.toThrow(/50 MiB/);
    await expect(inspectPhotos([photo(new Blob([full, "x"]))])).rejects.toThrow(/10 MiB/);
    const tooBig = new File([packed, new Uint8Array(1024)], "huge.lsphotos");
    await expect(unpackPhotos(tooBig)).rejects.toThrow(/\.lsphotos/);
    expect(lengths).toEqual([]);
  } finally {
    spy.mockRestore();
  }
});

it("rejects empty or excessive selections and zero-byte photos", async () => {
  for (const files of [[], Array<File>(11).fill(photo(jpeg)), [photo("")]]) {
    await expect(inspectPhotos(files)).rejects.toThrow();
    await expect(packPhotos("Desk", files)).rejects.toThrow();
  }
});

it.each(["", "  ", "x".repeat(81), ".", "..", "../sale", "x\\sale", "C:drive", "\tDesk", "a\0b", "a\u202eb", "\ud800"])(
  "rejects invalid labels on both sides (%j)", async label => {
    await expect(packPhotos(label, [photo(jpeg)])).rejects.toThrow(/label/);
    await expect(unpackPhotos(packet(manifest([jpeg.length], label)))).rejects.toThrow(/label/);
  },
);

it("requires a recognizable signature for every photo, including HEIF and WebP containers", async () => {
  for (const invalid of [
    photo("GIF89a"), photo(png.slice(0, 7), "image/png"), photo("RIFF1234WAVE", "image/webp"),
    photo(ftyp("avif", "mif1"), "image/heif"), photo(ftyp("mif1", "avif"), "image/heif"),
    photo(ftyp("isom", "heic"), "image/heic"), photo(ftyp("heic", "mif1").slice(0, 16), "image/heic"),
  ]) {
    await expect(packPhotos("Desk", [photo(jpeg), invalid])).rejects.toThrow(/Photo 2/);
    const forged = packet(manifest([jpeg.length, invalid.size]), new Blob([jpeg, invalid]));
    await expect(unpackPhotos(forged)).rejects.toThrow(/Photo 2/);
  }
  await expect(inspectPhotos([photo(png, "image/jpeg")])).rejects.toThrow(/Photo 1/);
});

it("rejects wrong magic, unknown versions, invalid framing, bad UTF-8 and extra or missing bytes", async () => {
  const good = manifest([jpeg.length]);
  for (const file of [
    photo(""), photo("not a photo packet"), packet(good, jpeg, 2), packet(good, jpeg, 1, 0),
    packet(good, jpeg, 1, 1025), packet(good, jpeg, 1, good.length - 1), packet("{"), packet("\ufeff" + good),
    packet(new Blob(['{"label":"', Uint8Array.of(255), '","sizes":[6]}'])),
    packet(good, jpeg.slice(0, -1)), packet(good, new Blob([jpeg, "x"])),
  ]) await expect(unpackPhotos(file)).rejects.toThrow(/\.lsphotos/);
});

it("enforces count, integer size and total bounds before interpreting the payload", async () => {
  for (const sizes of ["6", [], Array(11).fill(6)]) {
    await expect(unpackPhotos(packet(manifest(sizes)))).rejects.toThrow(/1 to 10 photos/);
  }
  for (const sizes of [["6"], [0, 6], [-1, 7], [1.5, 4.5], [MAX_BYTES + 1]]) {
    await expect(unpackPhotos(packet(manifest(sizes)))).rejects.toThrow(/10 MiB/);
  }
  const excess = [...Array(5).fill(MAX_BYTES), 1];
  await expect(unpackPhotos(packet(manifest(excess)))).rejects.toThrow(/50 MiB/);
});

it("only accepts canonical label and sizes with no duplicate or extra keys", async () => {
  for (const header of [
    "null", "[]", "{}", manifest([6], " Desk "),
    '{"label":"Other","label":"Desk","sizes":[6]}',
    '{"label":"Desk","sizes":[6],"name":"../escape.jpg"}',
  ]) await expect(unpackPhotos(packet(header))).rejects.toThrow();
});
