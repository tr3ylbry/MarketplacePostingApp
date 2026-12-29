/* global self, caches, fetch, Request, URL */

// Increment on every shell change. Let existing tabs finish with their own worker.
const version = 3;
const scope = new URL("./", self.location.href).href;
const prefix = `listing-studio-capture:shell:${scope}:v`;
const cacheName = prefix + version;
const index = new URL("index.html", scope).href;
const shell = new Set([
  "index.html", "capture.css", "capture.mjs", "packet.mjs", "manifest.webmanifest",
  "icon-192.png", "icon-512.png", "apple-touch-icon.png",
].map(file => new URL(file, scope).href));

function publicRequest(url) {
  return new Request(url, {
    credentials: "omit", mode: "same-origin", redirect: "error",
    referrerPolicy: "no-referrer", cache: "no-store",
  });
}

async function install() {
  if (self.registration.scope !== scope) throw new Error("Unexpected Capture scope.");
  // addAll commits the shell as one batch. No runtime request populates this cache.
  const cache = await caches.open(cacheName);
  await cache.addAll([...shell].map(publicRequest));
}

// A worker can survive storage eviction. Only the capture page can request
// a fresh readiness check, and a repair can fetch only the fixed public shell.
async function confirmShell() {
  const cache = await caches.open(cacheName);
  const keys = new Set((await cache.keys()).map(request => request.url));
  if (![...shell].every(url => keys.has(url))) await install();
}

self.addEventListener("message", event => {
  const port = event.ports[0];
  if (!port || event.data !== "check-shell" ||
      (event.source?.url !== index && event.source?.url !== scope)) return;
  event.waitUntil(confirmShell().then(() => port.postMessage(true), () => port.postMessage(false)));
});

async function retireOlderShells() {
  for (const key of await caches.keys()) {
    if (!key.startsWith(prefix)) continue;
    const previous = key.slice(prefix.length);
    if (/^\d+$/.test(previous) && Number(previous) < version) await caches.delete(key);
  }
}

self.addEventListener("install", event => event.waitUntil(install()));
self.addEventListener("activate", event => event.waitUntil(retireOlderShells()));

async function readShell(url) {
  try {
    const cached = await caches.match(url, { cacheName });
    if (cached) return cached;
  } catch {
    // The browser may disable or evict storage while the app is open.
  }
  return fetch(publicRequest(url));
}

self.addEventListener("fetch", event => {
  const { request } = event;
  if (request.method !== "GET" || request.headers.has("authorization") || request.headers.has("range")) return;
  const url = request.mode === "navigate" && request.url === scope ? index : request.url;
  if (shell.has(url)) event.respondWith(readShell(url));
});
