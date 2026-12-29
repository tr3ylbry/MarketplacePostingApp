// @vitest-environment node
import { spawnSync } from "node:child_process";
import {
  copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync,
} from "node:fs";
import { createRequire } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { runInNewContext } from "node:vm";
import sharp from "sharp";

const scope = "https://example.test/tools/capture/";
const shell = [
  "index.html", "capture.css", "capture.mjs", "packet.mjs", "manifest.webmanifest",
  "icon-192.png", "icon-512.png", "apple-touch-icon.png",
];

describe("phone pairing", () => {
  const { JSDOM } = createRequire(import.meta.url)("jsdom");
  const html = readFileSync("public/capture/index.html", "utf8");
  const token = "a".repeat(43), key = "b".repeat(43);
  const url = scope + "index.html#pair=" + token;
  const get = (id: string) => document.getElementById(id)!;
  let phone: Window & typeof globalThis;

  async function openPhone(marked = true, address = url) {
    vi.resetModules();
    phone = new JSDOM(html, { url: address }).window;
    if (marked) phone.document.documentElement.setAttribute("data-local-pair", "");
    const register = vi.fn().mockRejectedValue(new Error("no offline shell"));
    Object.defineProperty(phone.navigator, "serviceWorker", { value: { register } });
    const fetch = vi.fn<typeof globalThis.fetch>().mockResolvedValueOnce(Response.json({ key }));
    phone.fetch = fetch;
    vi.stubGlobal("window", phone);
    vi.stubGlobal("document", phone.document);
    vi.stubGlobal("navigator", phone.navigator);
    vi.stubGlobal("Image", phone.Image);
    await import("../../public/capture/capture.mjs");
    return { register, fetch };
  }
  afterEach(() => {
    URL.revokeObjectURL(phone.document.querySelector<HTMLAnchorElement>("#download")!.href);
    phone.close();
    vi.unstubAllGlobals();
  });

  it("ignores a pairing fragment on the ordinary offline page", async () => {
    const { fetch, register } = await openPhone(false);
    expect(html).toContain("connect-src 'none'");
    expect(fetch).not.toHaveBeenCalled();
    expect(register).toHaveBeenCalledOnce();
    expect(document.querySelector<HTMLElement>("#toMac")!.hidden).toBe(true);
  });

  it.each([url.replace("https:", "http:"), url + "x", scope + "index.html"])(
    "clears unusable pairing URLs without fetching or caching (%#)", async address => {
      const { fetch, register } = await openPhone(true, address);
      expect(phone.location.hash).toBe("");
      expect(fetch).not.toHaveBeenCalled();
      expect(register).not.toHaveBeenCalled();
      expect(document.getElementById("availability")!.textContent).toBe("Not paired");
    },
  );

  async function prepareItem() {
    const send = get("toMac") as HTMLButtonElement;
    expect(send.disabled).toBe(true);
    const file = new File([Uint8Array.of(0, 0, 0, 16), "ftypheic", new Uint8Array(4)], "photo.heic");
    Object.defineProperty(get("library"), "files", { value: [file], configurable: true });
    get("library").dispatchEvent(new phone.Event("change"));
    const label = get("label") as HTMLInputElement;
    label.value = "Blue pedal";
    label.dispatchEvent(new phone.Event("input"));
    await vi.waitFor(() => expect(send.disabled).toBe(false));
    return label;
  }

  it("keeps the backup and selection until Next item, then reuses the pairing", async () => {
    const { fetch } = await openPhone();
    const label = await prepareItem();
    fetch.mockResolvedValueOnce(Response.json({ received: true }, { status: 201 }));
    get("toMac").click();
    expect((get("controls") as HTMLFieldSetElement).disabled).toBe(true);
    expect((get("pack") as HTMLButtonElement).disabled).toBe(true);
    await vi.waitFor(() => expect(get("send").hidden).toBe(false));
    expect(get("send").querySelector("h1")!.textContent).toBe("Received on Mac");
    expect(get("download").getAttribute("download")).toMatch(/\.lsphotos$/);
    expect(get("back").hidden).toBe(true);
    phone.confirm = vi.fn().mockReturnValueOnce(false).mockReturnValueOnce(true);
    get("reset").click();
    expect(label.value).toBe("Blue pedal");
    get("reset").click();
    expect(label.value).toBe("");
    expect(get("photos").childElementCount).toBe(0);
    expect(get("toMac").hidden).toBe(false);
    await prepareItem();
    expect(fetch).toHaveBeenCalledTimes(2);
  });

  it.each([
    [201, "Couldn’t confirm"], [200, "Couldn’t confirm"], [409, "busy"], [413, "full"],
    [401, "Pairing expired"], [410, "Pairing expired"],
  ] as const)("keeps an unconfirmed send (%i) available without sending twice", async (status, warning) => {
    const { fetch, register } = await openPhone();
    const request = { method: "POST", mode: "same-origin", credentials: "omit", redirect: "error",
      referrer: "/", referrerPolicy: "same-origin", cache: "no-store" };
    expect(phone.location.hash).toBe("");
    expect(register).not.toHaveBeenCalled();
    expect(fetch).toHaveBeenCalledWith("/pair", expect.objectContaining({
      ...request, headers: { Authorization: "Bearer " + token }, body: undefined,
    }));
    const label = await prepareItem();
    expect(fetch).toHaveBeenCalledOnce();
    fetch.mockResolvedValueOnce(Response.json({ received: status !== 201 }, { status }));
    get("toMac").click();
    get("toMac").click();
    await vi.waitFor(() => expect(get("send").hidden).toBe(false));
    expect(fetch).toHaveBeenCalledWith("/send", expect.objectContaining({
      ...request, body: expect.any(File), headers: {
        Authorization: "Bearer " + key, "X-Capture-Id": expect.stringMatching(/^[a-f0-9-]{36}$/),
        "Content-Type": "application/octet-stream",
      },
    }));
    expect(get("delivery").textContent).toContain(warning);
    expect(get("download").getAttribute("download")).toMatch(/\.lsphotos$/);
    get("back").click();
    expect(label.value).toBe("Blue pedal");
    expect(get("photos").childElementCount).toBe(1);
    expect(get("toMac").hidden).toBe(true);
    expect(fetch).toHaveBeenCalledTimes(2);
  });
});

// Run the actual worker without a server, persistent browser storage or a network.
function worker(registrationScope = scope) {
  const listeners: Record<string, (event: object) => void> = {};
  const self = {
    location: new URL("sw.js", scope), registration: { scope: registrationScope },
    addEventListener(type: string, listener: (event: object) => void) { listeners[type] = listener; },
  };
  const addAll = vi.fn<(requests: Request[]) => Promise<void>>().mockResolvedValue(undefined);
  const entries = vi.fn().mockResolvedValue(shell.map(file => new Request(scope + file)));
  const caches = {
    open: vi.fn().mockResolvedValue({ addAll, keys: entries }),
    match: vi.fn().mockResolvedValue(new Response("offline")),
    keys: vi.fn().mockResolvedValue([]), delete: vi.fn(),
  };
  const fetch = vi.fn().mockResolvedValue(new Response("online"));
  runInNewContext(readFileSync("public/capture/sw.js", "utf8"), { self, caches, fetch, Request, URL });
  function lifecycle(type: "install" | "activate") {
    const waitUntil = vi.fn();
    listeners[type]({ waitUntil });
    return waitUntil.mock.calls[0][0];
  }
  function request(path: string, options: RequestInit = {}) {
    const respondWith = vi.fn();
    const request = { url: new URL(path, scope).href, mode: "navigate", method: "GET", ...options,
      headers: new Headers(options.headers) };
    listeners.fetch({ request, respondWith });
    return respondWith.mock.calls[0]?.[0];
  }
  async function check(url = scope + "index.html") {
    const waitUntil = vi.fn(), postMessage = vi.fn();
    listeners.message({ data: "check-shell", source: { url }, ports: [{ postMessage }], waitUntil });
    await waitUntil.mock.calls[0]?.[0];
    return postMessage.mock.calls[0]?.[0];
  }
  return { lifecycle, request, addAll, caches, fetch, entries, check };
}

it("keeps the home screen launch and icons within the exported directory", async () => {
  const manifest = JSON.parse(readFileSync("public/capture/manifest.webmanifest", "utf8"));
  expect(manifest).toMatchObject({ start_url: "./index.html", scope: "./", display: "standalone" });
  for (const size of [192, 512, 180]) {
    const file = size === 180 ? "apple-touch-icon.png" : `icon-${size}.png`;
    if (size !== 180) expect(manifest.icons).toContainEqual(expect.objectContaining({
      src: `./${file}`, sizes: `${size}x${size}`, type: "image/png",
    }));
    expect(await sharp(join("public/capture", file)).metadata()).toMatchObject({
      format: "png", width: size, height: size, hasAlpha: false,
    });
  }
});

it("installs only the static shell as an anonymous batch and scopes cache cleanup to earlier releases", async () => {
  const { lifecycle, addAll, caches } = worker();
  await lifecycle("install");
  expect(addAll).toHaveBeenCalledOnce();
  const [requests] = addAll.mock.calls[0];
  expect(requests.map(r => r.url).sort()).toEqual(shell.map(name => scope + name).sort());
  for (const request of requests) expect(request).toMatchObject({
    credentials: "omit", mode: "same-origin", redirect: "error", cache: "no-store", referrerPolicy: "no-referrer",
  });
  const current = caches.open.mock.calls[0][0];
  const prefix = `listing-studio-capture:shell:${scope}:v`;
  expect(current).toMatch(/^listing-studio-capture:shell:.*:v[1-9]\d*$/);
  caches.keys.mockResolvedValue([current, prefix + "0", prefix + "99999", prefix + "drafts", "other-app",
    "listing-studio-capture:shell:https://example.test/elsewhere/:v0"]);
  await lifecycle("activate");
  expect(caches.delete.mock.calls).toEqual([[prefix + "0"]]);
});

it("rejects a wider scope and does not mark a partial installation ready", async () => {
  const wide = worker("https://example.test/");
  await expect(wide.lifecycle("install")).rejects.toThrow("scope");
  expect(wide.caches.open).not.toHaveBeenCalled();
  const interrupted = worker();
  interrupted.addAll.mockRejectedValue(new Error("offline"));
  await expect(interrupted.lifecycle("install")).rejects.toThrow("offline");
});

it("serves only exact shell GETs from its own cache and never writes runtime data", async () => {
  const { request, lifecycle, caches, fetch, addAll } = worker();
  for (const path of ["../", "/api/auth", "/listings", "photo.jpg", "tmp.zip", "sw.js", "capture.css?private",
    "index.html?token=synthetic", "blob:https://example.test/id", "https://elsewhere.test/tools/capture/index.html"]) {
    expect(request(path)).toBeUndefined();
  }
  expect(request("index.html", { method: "POST" })).toBeUndefined();
  expect(request("capture.css", { headers: { authorization: "synthetic" } })).toBeUndefined();
  expect(request("packet.mjs", { headers: { range: "bytes=1-5" } })).toBeUndefined();
  expect(caches.match).not.toHaveBeenCalled();
  await lifecycle("install");
  const cacheName = caches.open.mock.calls[0][0];
  for (const path of [...shell, "./"]) {
    const response = await request(path);
    expect(response).toBeInstanceOf(Response);
    expect(caches.match).toHaveBeenLastCalledWith(scope + (path === "./" ? "index.html" : path), { cacheName });
  }
  expect(fetch).not.toHaveBeenCalled();
  caches.match.mockResolvedValue(undefined);
  await request("capture.css", { headers: { "x-test": "synthetic" } });
  const [fallback] = fetch.mock.calls[0];
  expect(fallback).toMatchObject({ url: scope + "capture.css", credentials: "omit", redirect: "error" });
  expect(fallback.headers.has("x-test")).toBe(false);
  expect(addAll).toHaveBeenCalledOnce();
});

describe("standalone capture export", () => {
  let root: string, source: string, output: string;
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), "capture-export-"));
    source = join(root, "public/capture");
    output = join(root, "site");
    mkdirSync(source, { recursive: true });
    mkdirSync(join(root, "scripts"));
    copyFileSync("scripts/export-capture.mjs", join(root, "scripts/export-capture.mjs"));
    for (const name of [...shell, "sw.js"]) copyFileSync(join("public/capture", name), join(source, name));
    for (const name of ["photo.jpg", ".env.local", "draft.json"]) {
      writeFileSync(join(source, name), `synthetic-${name}`);
    }
  });
  afterEach(() => rmSync(root, { recursive: true, force: true }));
  function runExport() {
    return spawnSync(process.execPath, ["scripts/export-capture.mjs", output], { cwd: root, env: { NODE_ENV: "test" } });
  }

  it("exports only the reviewed files and refuses to merge or overwrite", () => {
    expect(runExport().status).toBe(0);
    const expected = [...shell, "sw.js"].sort();
    expect(readdirSync(output).sort()).toEqual(expected);
    for (const name of expected) expect(readFileSync(join(output, name)).equals(readFileSync(join(source, name)))).toBe(true);
    writeFileSync(join(output, "index.html"), "preserve");
    expect(runExport().status).toBe(1);
    expect(readFileSync(join(output, "index.html"), "utf8")).toBe("preserve");
  });

  it("fails before creating a site when a required file is missing or linked", () => {
    const script = join(source, "packet.mjs");
    rmSync(script);
    expect(runExport().status).toBe(1);
    expect(existsSync(output)).toBe(false);
    symlinkSync("draft.json", script);
    expect(runExport().status).toBe(1);
    expect(existsSync(output)).toBe(false);
  });
});

it("reserves readiness for a complete offline shell and rejects unrelated repair requests", async () => {
  const { entries, addAll, check, caches } = worker();
  expect(await check("https://example.test/listings")).toBeUndefined();
  expect(caches.open).not.toHaveBeenCalled();
  expect(await check()).toBe(true);
  expect(addAll).not.toHaveBeenCalled();
  entries.mockResolvedValue([new Request(scope + "index.html")]);
  addAll.mockRejectedValueOnce(new Error("offline"));
  expect(await check()).toBe(false);
  expect(await check()).toBe(true);
  expect(addAll).toHaveBeenCalledTimes(2);
  expect(addAll.mock.calls[1][0].map(r => r.url)).toEqual(shell.map(name => scope + name));
});
