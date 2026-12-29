/* global File, TextEncoder, TextDecoder */
// Shared by the standalone capture page and the editor. Keep dependency-free.
export const MAX_FILES = 10;
export const MAX_BYTES = 10 * 1024 * 1024;
export const MAX_TOTAL_BYTES = 50 * 1024 * 1024;
export const MAX_LABEL = 80;

// v1: magic, uint16 big-endian header length, canonical UTF-8 JSON, then
// consecutive original photos (including any EXIF). No names, paths or URLs.
const encoder = new TextEncoder();
const magic = encoder.encode("LSPHOTOS1\n");
const prefixSize = magic.length + 2;
const maxHeader = 1024;
const invalidPacket = "Choose a complete .lsphotos file made by the capture page.";

function cleanLabel(value) {
  const label = typeof value === "string" ? value.trim() : "";
  if (!label || label.length > MAX_LABEL || label === "." || label === ".." ||
      /[\\/:\p{Cc}\p{Cs}\p{Bidi_Control}\p{Zl}\p{Zp}]/u.test(value)) {
    throw new Error("Use a short label (1–80 characters) without paths or control characters.");
  }
  return label;
}

function checkSizes(sizes) {
  if (!Array.isArray(sizes) || !sizes.length || sizes.length > MAX_FILES) {
    throw new Error("Choose 1 to 10 photos.");
  }
  let total = 0;
  for (const size of sizes) {
    if (!Number.isSafeInteger(size) || size <= 0 || size > MAX_BYTES) {
      throw new Error("Choose nonempty photos up to 10 MiB each.");
    }
    total += size;
  }
  if (total > MAX_TOTAL_BYTES) throw new Error("Choose up to 50 MiB of photos in total.");
  return total;
}

async function read(blob, start, end) {
  try {
    return new Uint8Array(await blob.slice(start, end).arrayBuffer());
  } catch {
    throw new Error("Could not read the selected file. Select it again.");
  }
}

// Only inspect signatures here. Conversion and upload checks still apply.
async function photoType(blob) {
  const bytes = await read(blob, 0, 256);
  const tag = offset => String.fromCharCode(...bytes.subarray(offset, offset + 4));
  if (bytes[0] === 255 && bytes[1] === 216 && bytes[2] === 255) return "image/jpeg";
  if ([137, 80, 78, 71, 13, 10, 26, 10].every((byte, i) => bytes[i] === byte)) return "image/png";
  if (tag(0) === "RIFF" && tag(8) === "WEBP") return "image/webp";
  if (tag(4) === "ftyp") {
    const size = new DataView(bytes.buffer).getUint32(0);
    if (size < 16 || size > bytes.length || size % 4) return null;
    const brands = [tag(8)];
    for (let i = 16; i < size; i += 4) brands.push(tag(i));
    // AVIF also uses generic HEIF brands, but the uploader does not accept it.
    if (brands.some(brand => brand === "avif" || brand === "avis")) return null;
    const heic = brand => /^(heic|heix|hevc|hevx|heim|heis|hevm|hevs)$/.test(brand);
    if (heic(brands[0])) return "image/heic";
    if (brands[0] === "mif1" || brands[0] === "msf1") return brands.some(heic) ? "image/heic" : "image/heif";
  }
  return null;
}

async function checkedType(blob, index) {
  const type = await photoType(blob);
  const heif = value => value === "image/heic" || value === "image/heif";
  const declared = blob.type && blob.type !== "application/octet-stream";
  // A phone picker can deliver JPEG bytes under the original HEIC/HEIF type.
  const phoneConversion = heif(blob.type) && (heif(type) || type === "image/jpeg");
  if (!type || (declared && blob.type !== type && !phoneConversion)) {
    throw new Error(`Photo ${index + 1} must be a JPEG, PNG, WebP, HEIC or HEIF file with a matching format.`);
  }
  return type;
}

async function validatedPhotos(files) {
  // Snapshot before the first await and keep one excess entry to detect overflow.
  const photos = files.slice(0, MAX_FILES + 1);
  checkSizes(photos.map(file => file.size));
  const types = [];
  for (const [index, photo] of photos.entries()) types.push(await checkedType(photo, index));
  return { photos, types };
}

/** @param {File[]} files */
export async function inspectPhotos(files) {
  return (await validatedPhotos(files)).types;
}

/**
 * @param {string} label
 * @param {File[]} files
 */
export async function packPhotos(label, files) {
  const trimmed = cleanLabel(label);
  const { photos } = await validatedPhotos(files);
  const header = encoder.encode(JSON.stringify({ label: trimmed, sizes: photos.map(file => file.size) }));
  if (header.length > maxHeader) throw new Error(invalidPacket);
  const length = new Uint8Array(2);
  new DataView(length.buffer).setUint16(0, header.length);
  const stem = trimmed.replace(/[^a-z0-9]+/gi, "-").slice(0, 32).replace(/^-|-$/g, "") || "photos";
  return new File([magic, length, header, ...photos], `listing-${stem}-${Date.now()}.lsphotos`, {
    type: "application/octet-stream",
  });
}

/** @param {File} file */
export async function unpackPhotos(file) {
  if (file.size <= prefixSize || file.size > prefixSize + maxHeader + MAX_TOTAL_BYTES) throw new Error(invalidPacket);
  const prefix = await read(file, 0, prefixSize);
  if (!magic.every((byte, i) => prefix[i] === byte)) throw new Error(invalidPacket);
  const length = new DataView(prefix.buffer).getUint16(magic.length);
  let offset = prefixSize + length;
  if (!length || length > maxHeader || offset >= file.size) throw new Error(invalidPacket);
  const header = await read(file, prefixSize, offset);
  let text, parsed;
  try {
    text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: true }).decode(header);
    parsed = JSON.parse(text);
  } catch {
    throw new Error(invalidPacket);
  }
  const label = cleanLabel(parsed?.label);
  const sizes = parsed?.sizes;
  const total = checkSizes(sizes);
  // Canonical encoding also rejects duplicate keys and unrecognized fields.
  if (text !== JSON.stringify({ label, sizes }) || offset + total !== file.size) throw new Error(invalidPacket);

  const files = [];
  for (const [index, size] of sizes.entries()) {
    const photo = file.slice(offset, offset + size);
    const type = await checkedType(photo, index);
    const extension = type === "image/jpeg" ? "jpg" : type.slice(6);
    files.push(new File([photo], `photo-${String(index + 1).padStart(2, "0")}.${extension}`, { type }));
    offset += size;
  }
  return { label, files };
}
