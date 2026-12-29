// @vitest-environment node
import { randomUUID } from "node:crypto";
import { chmodSync, mkdtempSync, rmSync } from "node:fs";
import { request } from "node:https";
import { tmpdir } from "node:os";
import { join } from "node:path";
import sharp from "sharp";
import { packPhotos } from "../../../public/capture/packet.mjs";
import { captureCertificate } from "../../test/captureCertificate";
import { readPairingCode } from "../../test/readPairingCode";
import { phoneTLS } from "./listener";
import { listenForPhotos } from "./receiver";
import { captureSettings } from "./settings";

const directory = mkdtempSync(join(tmpdir(), "test-qr-"));
const config = { directory, ip: "127.0.0.1", origin: "http://127.0.0.1:3100" };
let ca: Buffer, pack: Buffer;
const live = vi.fn<() => Promise<boolean>>();
type Receiver = Awaited<ReturnType<typeof listenForPhotos>>;
let receiver: Receiver | undefined;
beforeAll(async () => {
  ca = captureCertificate(directory).ca;
  const photo = await sharp({ create: { width: 320, height: 120, channels: 3, background: "blue" } }).png().toBuffer();
  pack = Buffer.from(await (await packPhotos("Delay", [new File([photo], "secret-name.png")])).arrayBuffer());
});
afterAll(() => rmSync(directory, { recursive: true, force: true }));
afterEach(() => {
  receiver?.inbox.dispose();
  receiver = undefined;
  live.mockReset();
  vi.restoreAllMocks();
});

async function start() {
  live.mockResolvedValue(true);
  receiver = await listenForPhotos(config, live);
  const { inbox, qr } = receiver;
  const url = await readPairingCode(qr);
  const code = url.hash.slice(6);
  function call(path: string, token = "", bytes = Buffer.alloc(0) as Buffer, extra = {}) {
    return new Promise<{ status: number; body: string }>((resolve, reject) => {
      const headers = token ? {
        origin: url.origin, authorization: "Bearer " + token, "content-length": String(bytes.length),
        "content-type": "application/octet-stream", "x-capture-id": randomUUID(), ...extra,
      } : extra;
      const req = request({ hostname: "127.0.0.1", port: url.port, agent: false, ca, path,
        headers, method: token ? "POST" : "GET", timeout: 3000 }, res => {
        let body = "";
        res.on("data", chunk => { body += chunk; });
        res.on("end", () => resolve({ status: res.statusCode!, body }));
        res.on("error", reject);
      });
      req.on("error", reject);
      req.on("timeout", () => req.destroy(new Error("Local test timeout.")));
      req.end(bytes);
    });
  }
  async function pair(): Promise<string> {
    const result = await call("/pair", code);
    expect(result.status).toBe(200);
    return JSON.parse(result.body).key;
  }
  return { call, code, pair, inbox };
}

it("requires explicit local configuration and an owner-only matching key", () => {
  const env = { NODE_ENV: "production" as const, BETTER_AUTH_URL: config.origin, LISTING_STUDIO_PHONE_TLS: directory };
  for (const ip of ["127.0.0.1", "0.0.0.0", "224.1.2.3", "1.2.3.4", "172.32.0.1", "hostname.local"]) {
    expect(captureSettings({ ...env, LISTING_STUDIO_PHONE_IP: ip })).toBeNull();
  }
  const local = { ...env, LISTING_STUDIO_PHONE_IP: "192.168.1.4" };
  expect(captureSettings(local)?.ip).toBe(local.LISTING_STUDIO_PHONE_IP);
  expect(captureSettings({ ...local, MARKETPLACE_TEST_BUILD: "1" })).toBeNull();
  expect(() => phoneTLS({ ...config, ip: local.LISTING_STUDIO_PHONE_IP })).toThrow();
  const key = join(directory, "key.pem");
  chmodSync(key, 0o644);
  try { expect(() => phoneTLS(config)).toThrow(); } finally { chmodSync(key, 0o600); }
});

it("serves a narrow upload-only shell, with no editor, worker, manifest or cross-site access", async () => {
  const { call, code } = await start();
  const page = await call("/capture/index.html");
  expect(page.status).toBe(200);
  expect(page.body).toContain("data-local-pair");
  expect(page.body).not.toContain("manifest.webmanifest");
  for (const path of ["/", "/capture/index.html?x", "/capture/sw.js", "/api/listings/capture", "/send", "/key.pem"]) {
    expect((await call(path)).status).toBe(403);
  }
  for (const headers of [{ host: "127.0.0.1:1" }, { origin: "null" }, { cookie: "a=b" },
    { "sec-fetch-site": "cross-site" }, { "content-encoding": "gzip" }]) {
    expect((await call("/pair", code, undefined, headers)).status).toBe(403);
  }
  expect(live).not.toHaveBeenCalled();
  const replies = await Promise.all([call("/pair", code), call("/pair", code)]);
  expect(replies.map(result => result.status).sort()).toEqual([200, 401]);
  expect(live).toHaveBeenCalledOnce();
});

it("rejects malformed data, replays after removal and changes of authority", async () => {
  const { inbox, pair, call, code } = await start();
  const key = await pair();
  expect((await call("/send", code, pack)).status).toBe(401);
  expect((await call("/send", key, pack.subarray(0, -1))).status).toBe(400);
  expect((await call("/send", key, pack, { "x-capture-id": "path" })).status).toBe(400);
  expect((await call("/send", key, pack, { "content-length": String(51 * 1024 * 1024) })).status).toBe(413);
  expect(inbox.visit().items).toHaveLength(0);
  const header = { "x-capture-id": randomUUID() };
  expect((await call("/send", key, pack, header)).status).toBe(201);
  const { items } = inbox.visit();
  expect(items).toEqual([{ id: expect.any(String), label: "Delay", count: 1, opened: false }]);
  expect(Buffer.from(await new Response(inbox.open(items[0].id, "save")).arrayBuffer())).toEqual(pack);
  expect(inbox.visit().items[0].opened).toBe(false);
  expect(Buffer.from(await new Response(inbox.open(items[0].id)).arrayBuffer())).toEqual(pack);
  expect(inbox.visit().items[0].opened).toBe(true);
  inbox.remove(items[0].id);
  expect(inbox.open(items[0].id)).toBeNull();
  expect((await call("/send", key, pack, header)).status).toBe(409);
  for (let i = 1; i < 10; i++) expect((await call("/send", key, pack)).status).toBe(201);
  expect((await call("/send", key, pack)).status).toBe(413);
});

it("checks the session again after receiving bytes and disposes on confirmed revocation", async () => {
  const { inbox, pair, call } = await start();
  const key = await pair();
  expect((await call("/send", key, pack)).status).toBe(201);
  live.mockResolvedValueOnce(true).mockResolvedValueOnce(false);
  await expect(call("/send", key, pack)).rejects.toThrow();
  expect(inbox.empty()).toBe(true);
});

it("stops on database uncertainty, retains previous packs until expiry and accepts no delayed send", async () => {
  const { inbox, pair, call } = await start();
  const key = await pair();
  expect((await call("/send", key, pack)).status).toBe(201);
  live.mockRejectedValueOnce(new Error("No session check available"));
  await expect(call("/send", key, pack)).rejects.toThrow();
  const stopped = inbox.visit();
  expect(stopped.active).toBe(false);
  expect(stopped.items).toHaveLength(1);
  vi.spyOn(Date, "now").mockReturnValue(stopped.expiresAt);
  expect(inbox.open(stopped.items[0].id)).toBeNull();
  expect(inbox.empty()).toBe(true);
});

it("does not extend the QR window with polling", async () => {
  const { inbox } = await start();
  const { expiresAt } = inbox.visit();
  const clock = vi.spyOn(Date, "now").mockReturnValue(expiresAt - 1);
  expect(inbox.visit().active).toBe(true);
  clock.mockReturnValue(expiresAt);
  expect(inbox.empty()).toBe(true);
});

it("shuts down after two minutes without the Mac, even when the phone is paired", async () => {
  const { inbox, pair } = await start();
  await pair();
  expect(inbox.visit().paired).toBe(true);
  vi.spyOn(Date, "now").mockReturnValue(Date.now() + 120_000);
  expect(inbox.empty()).toBe(true);
});
