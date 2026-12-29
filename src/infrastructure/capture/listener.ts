import { X509Certificate, createPrivateKey } from "node:crypto";
import { constants, fstatSync, closeSync, lstatSync, openSync, readFileSync, realpathSync } from "node:fs";
import { BlockList, isIPv4 } from "node:net";
import { networkInterfaces } from "node:os";
import { join, sep } from "node:path";
import { privateIPv4, type CaptureSettings } from "./settings";

function readLocal(path: string, secret: boolean) {
  const fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
  try {
    const stat = fstatSync(fd);
    if (!stat.isFile() || stat.size > 65536 ||
        (secret && (stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0))) throw new Error("Invalid TLS file.");
    return readFileSync(fd);
  } finally { closeSync(fd); }
}

export function phoneTLS({ ip, directory }: CaptureSettings) {
  const root = realpathSync(directory);
  const stat = lstatSync(root);
  if (!stat.isDirectory() || stat.uid !== process.getuid?.() || (stat.mode & 0o077) !== 0 ||
      root === process.cwd() || root.startsWith(process.cwd() + sep)) throw new Error("Use a private certificate directory.");
  const cert = readLocal(join(root, "cert.pem"), false);
  const leaf = new X509Certificate(cert);
  if (leaf.ca || leaf.checkIP(ip) !== ip || !(leaf.validFromDate.getTime() <= Date.now() &&
      leaf.validToDate.getTime() > Date.now() + 32 * 60_000)) throw new Error("Invalid receiver certificate.");
  const key = readLocal(join(root, "key.pem"), true);
  try {
    if (!leaf.checkPrivateKey(createPrivateKey(key))) throw new Error("Unmatched key.");
    return { cert, key };
  } catch (error) { key.fill(0); throw error; }
}

export function localPeer(ip: string) {
  const nic = Object.values(networkInterfaces()).flat().find(n => n?.address === ip && n.family === "IPv4");
  if (!nic?.cidr) throw new Error("Interface unavailable.");
  if (ip === "127.0.0.1" && nic.internal) return (peer: string) => peer === ip;
  const bits = Number(nic.cidr.split("/")[1]);
  if (nic.internal || !privateIPv4(ip) || !Number.isInteger(bits) || bits < 8 || bits > 32) {
    throw new Error("Private network required.");
  }
  const subnet = new BlockList();
  subnet.addSubnet(ip, bits, "ipv4");
  return (peer: string) => isIPv4(peer) && privateIPv4(peer) && subnet.check(peer, "ipv4");
}

// Files come from one fixed list, never from request paths. Only this copy
// can pair. The standalone offline export still forbids all connections.
export function phonePage() {
  const folder = join(process.cwd(), "public/capture");
  const html = readFileSync(join(folder, "index.html"), "utf8");
  if (!html.includes('<html lang="en">') || !html.includes("connect-src 'none'")) throw new Error("Unexpected shell.");
  const page = html.replace('<html lang="en">', '<html lang="en" data-local-pair>')
    .replace("connect-src 'none'", "connect-src 'self'")
    .replace(/\s*<link rel="manifest"[^>]+>/, "");
  return new Map<string, [string, Buffer]>([
    ["/capture/index.html", ["text/html; charset=utf-8", Buffer.from(page)]],
    ["/capture/capture.css", ["text/css", readFileSync(join(folder, "capture.css"))]],
    ["/capture/capture.mjs", ["text/javascript", readFileSync(join(folder, "capture.mjs"))]],
    ["/capture/packet.mjs", ["text/javascript", readFileSync(join(folder, "packet.mjs"))]],
    ["/capture/icon-192.png", ["image/png", readFileSync(join(folder, "icon-192.png"))]],
    ["/capture/apple-touch-icon.png", ["image/png", readFileSync(join(folder, "apple-touch-icon.png"))]],
  ]);
}
