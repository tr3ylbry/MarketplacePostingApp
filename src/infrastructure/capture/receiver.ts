import { randomBytes, randomUUID, timingSafeEqual } from "node:crypto";
import type { IncomingMessage, ServerResponse } from "node:http";
import { createServer } from "node:https";
import type { Socket } from "node:net";
import qrcode from "qrcode-generator";
import { MAX_TOTAL_BYTES, unpackPhotos } from "../../../public/capture/packet.mjs";
import { localPeer, phonePage, phoneTLS } from "./listener";
import type { CaptureSettings } from "./settings";

const minute = 60_000;
const packLimit = MAX_TOTAL_BYTES + 1036; // v1 prefix plus maximum header
const inboxLimit = 150 * 1024 * 1024;
const uuid = /^[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}$/i;
const secret = () => randomBytes(32).toString("base64url");
type Item = { id: string; label: string; count: number; opened: boolean; bytes: Buffer<ArrayBuffer> };

function authorized(request: IncomingMessage, key: string) {
  const header = request.headers.authorization;
  if (!key || !header || !/^Bearer [\w-]{43}$/.test(header)) return false;
  return timingSafeEqual(Buffer.from(header.slice(7)), Buffer.from(key));
}

function reply(response: ServerResponse, status: number, data?: object) {
  response.writeHead(status, { "Content-Type": "application/json" });
  response.end(data && JSON.stringify(data));
}

// A single in-process session. The phone can only claim one QR and deliver
// packets. Listing Studio retains sole read access on its original origin.
export async function listenForPhotos(settings: CaptureSettings, sessionLive: () => Promise<boolean>) {
  const allowPeer = localPeer(settings.ip);
  const page = phonePage();
  const tls = phoneTLS(settings);
  const server = (() => {
    try {
      return createServer({ ...tls, minVersion: "TLSv1.2", maxHeaderSize: 8192, handshakeTimeout: 5000,
        headersTimeout: 8000, requestTimeout: 90_000, connectionsCheckingInterval: 1000 });
    } finally { tls.key.fill(0); }
  })();
  let active = true;
  let busy = false;
  let pairCode = secret(), key = "", pairedPeer = "", host = "";
  let expiresAt = Date.now() + 2 * minute;
  let lastVisit = Date.now();
  const received = new Set<string>();
  const items = new Map<string, Item>();
  const sockets = new Set<Socket>();
  let timer: ReturnType<typeof setInterval> | undefined;

  function remove(id: string) {
    items.get(id)?.bytes.fill(0);
    items.delete(id);
    if (!active && !items.size) clearInterval(timer);
  }
  function stop() {
    if (active) {
      active = false;
      key = pairCode = "";
      server.close();
      for (const socket of sockets) socket.destroy();
    }
    if (!items.size) clearInterval(timer);
  }
  function dispose() {
    for (const id of items.keys()) remove(id);
    stop();
  }
  function checkTime() {
    const now = Date.now();
    if (now >= expiresAt) dispose();
    else if (now - lastVisit >= 2 * minute) stop();
    return active;
  }
  async function live() {
    try {
      if (!await sessionLive()) dispose();
    } catch { stop(); }
    return checkTime();
  }

  async function receive(req: IncomingMessage, res: ServerResponse) {
    res.setHeaders(new Headers({
      "Cache-Control": "no-store", "Referrer-Policy": "no-referrer", "Connection": "close",
      "X-Content-Type-Options": "nosniff", "Cross-Origin-Resource-Policy": "same-origin",
      "Content-Security-Policy": "default-src 'none'; script-src 'self'; style-src 'self'; img-src 'self' blob:; connect-src 'self'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'",
    }));
    const peer = req.socket.remoteAddress;
    const h = req.headers;
    if (!peer || !allowPeer(peer) || !checkTime() || h.host !== host || h["transfer-encoding"] || h["content-encoding"] ||
        Object.values(req.headersDistinct).some(values => values && values.length !== 1)) return reply(res, 403);

    const asset = page.get(req.url ?? "");
    if (req.method === "GET" && asset && !Number(h["content-length"])) {
      res.writeHead(200, { "Content-Type": asset[0] });
      return res.end(asset[1]);
    }
    if (req.method !== "POST" || h.origin !== "https://" + host || h.cookie ||
        (h["sec-fetch-site"] && h["sec-fetch-site"] !== "same-origin")) return reply(res, 403);

    if (req.url === "/pair") {
      if (Number(h["content-length"] ?? 0) !== 0 || !authorized(req, pairCode)) return reply(res, 401);
      pairCode = ""; // consume before the first await, including on a lost reply
      if (!await live() || res.destroyed) return stop();
      pairedPeer = peer;
      key = secret();
      expiresAt = Date.now() + 30 * minute;
      return reply(res, 200, { key });
    }
    if (req.url !== "/send" || peer !== pairedPeer || !authorized(req, key)) return reply(res, 401);
    const id = h["x-capture-id"];
    if (h["content-type"] !== "application/octet-stream" || typeof id !== "string" || !uuid.test(id)) return reply(res, 400);
    if (busy || received.has(id)) return reply(res, 409);
    const size = Number(h["content-length"]);
    const used = Array.from(items.values()).reduce((sum, item) => sum + item.bytes.length, 0);
    if (!Number.isSafeInteger(size) || size <= 0 || size > packLimit || received.size >= 10 || used + size > inboxLimit) {
      return reply(res, 413);
    }

    busy = true;
    let bytes: Buffer<ArrayBuffer> | undefined;
    const until = Date.now() + 90_000;
    const deadline = setTimeout(() => res.destroy(), 90_000);
    try {
      if (!await live() || res.destroyed || Date.now() >= until) return res.destroy();
      bytes = Buffer.alloc(size);
      let offset = 0;
      for await (const chunk of req) {
        if (!Buffer.isBuffer(chunk) || offset + chunk.length > size) throw new Error("Incomplete pack.");
        offset += chunk.copy(bytes, offset);
      }
      if (offset !== size || !req.complete) return reply(res, 400);
      const pack = await unpackPhotos(new File([bytes], "capture.lsphotos"));
      if (!await live() || res.destroyed || Date.now() >= until) return res.destroy();
      const itemId = randomUUID();
      items.set(itemId, { id: itemId, label: pack.label, count: pack.files.length, opened: false, bytes });
      received.add(id);
      bytes = undefined; // ownership moved to the Mac's temporary inbox
      reply(res, 201, { received: true });
    } finally {
      clearTimeout(deadline);
      bytes?.fill(0);
      busy = false;
    }
  }

  server.maxConnections = 8;
  server.maxRequestsPerSocket = 1;
  server.on("connection", socket => {
    if (!socket.remoteAddress || !allowPeer(socket.remoteAddress)) return socket.destroy();
    sockets.add(socket);
    socket.once("close", () => sockets.delete(socket));
  });
  server.on("checkContinue", (_req, res) => reply(res, 417));
  server.on("request", (req, res) => {
    receive(req, res).catch(() => {
      if (!res.headersSent && !res.destroyed) reply(res, 400);
      else res.destroy();
    });
  });

  try {
    await new Promise<void>((resolve, reject) => {
      server.once("error", reject);
      server.listen({ host: settings.ip, port: 0, exclusive: true }, () => {
        server.off("error", reject);
        server.on("error", stop);
        resolve();
      });
    });
    const address = server.address();
    if (!address || typeof address === "string" || address.address !== settings.ip) throw new Error("Bind failed.");
    host = settings.ip + ":" + address.port;
    const code = qrcode(0, "M");
    code.addData("https://" + host + "/capture/index.html#pair=" + pairCode);
    code.make();
    timer = setInterval(checkTime, 1000).unref();
    return {
      qr: code.createDataURL(6),
      inbox: {
        stop, dispose,
        empty: () => !checkTime() && !items.size,
        visit() {
          checkTime();
          lastVisit = Date.now();
          return { active, paired: active && !!key, expiresAt,
            items: Array.from(items.values(), ({ id, label, count, opened }) => ({ id, label, count, opened })) };
        },
        remove,
        open(id: string, action: "open" | "save" = "open") {
          checkTime();
          const item = items.get(id);
          if (!item) return null;
          if (action === "open") item.opened = true;
          // Stream a bounded copy at a time, even on concurrent reads.
          let offset = 0;
          return new ReadableStream<Uint8Array>({
            pull(controller) {
              checkTime();
              if (!items.has(id)) return controller.error(new Error("Photo pack expired."));
              const end = Math.min(offset + 65536, item.bytes.length);
              controller.enqueue(new Uint8Array(item.bytes.subarray(offset, end)));
              offset = end;
              if (offset === item.bytes.length) controller.close();
            },
          });
        },
      },
    };
  } catch (error) {
    dispose();
    throw error;
  }
}
