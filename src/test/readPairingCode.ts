import jsQR from "jsqr";
import sharp from "sharp";

export async function readPairingCode(src: string) {
  const {data, info} = await sharp(Buffer.from(src.split(",")[1], "base64")).ensureAlpha()
    .raw().toBuffer({ resolveWithObject: true });
  const decoded = jsQR(new Uint8ClampedArray(data), info.width, info.height);
  if (!decoded) throw new Error("Unreadable QR.");
  const url = new URL(decoded.data);
  if (url.protocol !== "https:" || url.hostname !== "127.0.0.1" || !url.port || url.username || url.password ||
      url.pathname !== "/capture/index.html" || url.search || !/^#pair=[\w-]{43}$/.test(url.hash)) {
    throw new Error("Expected a temporary loopback pairing.");
  }
  return url;
}
