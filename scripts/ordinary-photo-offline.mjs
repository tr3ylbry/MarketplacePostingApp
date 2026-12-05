import { createRequire, registerHooks, syncBuiltinESMExports } from "node:module";
const require = createRequire(import.meta.url);
/** Process-local guard for this offline CLI, not an application sandbox. */
export function installPhotoBenchmarkGuards() {
  const restorations = []; let violations = 0;
  const blocked = () => { violations++; throw Error("Offline photo benchmark refused non-fixture access."); };
  const replace = (object, key, value) => { const previous = Object.getOwnPropertyDescriptor(object, key); Object.defineProperty(object, key, { configurable: true, writable: true, value }); restorations.push(() => previous ? Object.defineProperty(object, key, previous) : delete object[key]); };
  for (const [name, methods] of [["node:net", ["connect", "createConnection", "createServer"]], ["node:tls", ["connect", "createServer"]], ["node:http", ["request", "get", "createServer"]], ["node:https", ["request", "get", "createServer"]], ["node:http2", ["connect", "createServer", "createSecureServer"]], ["node:dgram", ["createSocket"]], ["node:child_process", ["spawn", "spawnSync", "exec", "execSync", "execFile", "execFileSync", "fork"]]]) {
    const object = require(name); for (const key of methods) replace(object, key, blocked);
  }
  replace(require("node:net").Socket.prototype, "connect", blocked);
  for (const object of [require("node:dns"), require("node:dns").promises]) for (const key of Object.keys(object)) if (/^(?:getServers|setServers|lookup|lookupService|resolve.*|reverse|Resolver)$/.test(key)) replace(object, key, blocked);
  replace(globalThis, "fetch", blocked); replace(globalThis, "WebSocket", blocked);
  const fs = require("node:fs"), privatePath = p => /(?:^|\/)\.env(?:\.|$)|(?:^|\/)\.(?:aws|ssh|codex|agents|npmrc|netrc|vercel|config)(?:\/|$)/.test(String(p));
  for (const [object, keys] of [[fs, ["readFileSync", "readFile", "openSync", "open", "createReadStream"]], [fs.promises, ["readFile", "open"]]]) for (const key of keys) {
    const previous = object[key]; replace(object, key, function (path, ...args) { if (privatePath(path)) return blocked(); return Reflect.apply(previous, this, [path, ...args]); });
  }
  const hook = registerHooks({ resolve(specifier, context, next) {
    if (/^(?:@vercel\/|pg(?:$|\/)|pg-pool|better-auth|dotenv)/.test(specifier) || /(?:ebayClient|captureClient|tokenCipher|vercelBlobImageStorage)/.test(specifier)) return blocked();
    return next(specifier, context);
  } });
  syncBuiltinESMExports();
  return { assertClean() { if (violations) throw Error("Offline guard violation occurred."); }, count: () => violations,
    close() { hook.deregister(); for (const restore of restorations.reverse()) restore(); syncBuiltinESMExports(); } };
}
