import { createHash, X509Certificate, createPrivateKey } from "node:crypto";
import { lstatSync, readFileSync, realpathSync, writeFileSync } from "node:fs";
import { createServer } from "node:https";
import { resolve } from "node:path";
import { homedir } from "node:os";
import { parse } from "dotenv";
import { betterAuth } from "better-auth";
import { fromNodeHeaders } from "better-auth/node";
import { drizzle } from "drizzle-orm/node-postgres";
import { z } from "zod";
import { authOptions } from "../../src/auth/options";
import * as schema from "../../src/infrastructure/db/schema";
import { ebayConfig } from "../../src/infrastructure/ebay/config";
import { LOCAL_ORIGIN, localDatabase, openLocalDatabasePool, openLocalSessionReader } from "../local-session";
import { assertLocalOperatorLaunchEnvironment } from "../local-image-operator-source";
import { assertCheckout, OPERATOR_ROOT } from "../reviewed-checkout";
import { draft } from "./contract";
import { install } from "./journal";
import { offerProbe } from "./workflow";
import { sendOnce } from "./transport";
import { browser } from "./browser";

const hash = z.string().regex(/^[0-9a-f]{64}$/);
const sha = z.string().regex(/^[0-9a-f]{40}$/);
const approval = z.strictObject({
  mode: z.literal("one-disposable-offer-v1"), head: sha, tree: sha, lockfile: hash,
  githubPin: hash, sellerPin: hash, stablePin: hash, configuration: hash, database: z.string().regex(/^mpa_offer_[a-f0-9]{24}$/),
  listing: z.uuidv4(), version: z.iso.datetime(), expires: z.int().positive(),
  exclusiveSeller: z.literal(true), residualsAccepted: z.literal(true), ceiling: z.literal(9),
});
function privateFile(path: string) {
  const file = lstatSync(path);
  if (!file.isFile() || file.uid !== process.getuid?.() || file.mode & 0o077 || file.size > 32768 ||
      realpathSync(path) !== path) throw Error();
  return readFileSync(path);
}
const digest = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");

export function verifyActivation(bytes: Buffer, seal: string, now: number) {
  if (digest(bytes) !== hash.parse(seal)) throw Error();
  const pins = approval.parse(JSON.parse(bytes.toString("utf8")));
  if (pins.expires <= now || pins.expires > now + 1800000 || Date.parse(pins.version) > now ||
      now - Date.parse(pins.version) > 1800000 ||
      new Set([pins.githubPin, pins.sellerPin, pins.stablePin]).size !== 3) throw Error();
  return pins;
}

export function destination(env: NodeJS.ProcessEnv, name: string) {
  const url = localDatabase(env);
  if (!/^mpa_offer_[a-f0-9]{24}$/.test(name) || url.hostname !== "127.0.0.1" ||
      !url.port || url.pathname !== "/" + name || url.search || url.hash || !url.username || !url.password) throw Error();
}

export async function launch(args: string[]) {
  if (args.length !== 2 || args[0] !== "--approved-offer" || process.versions.node.split(".")[0] !== "24") throw Error();
  assertLocalOperatorLaunchEnvironment(process.env);
  if (process.env.NODE_ENV === "production" || Object.keys(process.env).some(k => /^(PG|DATABASE_URL|TEST_|EBAY_|BETTER_AUTH_|GITHUB_|VERCEL|NODE_USE_ENV_PROXY)/i.test(k))) throw Error();
  const seal = hash.parse(args[1]);
  const directory = resolve(OPERATOR_ROOT, "..");
  if (lstatSync(directory).mode & 0o077 || realpathSync(directory) !== directory) throw Error();
  const pins = verifyActivation(privateFile(resolve(directory, "approval.json")), seal, Date.now());
  const verify = () => assertCheckout(pins.head, [
    "scripts/unpublished-offer.ts","scripts/offer-probe/launch.ts","scripts/offer-probe/workflow.ts",
    "scripts/offer-probe/contract.ts","scripts/offer-probe/journal.ts","scripts/offer-probe/transport.ts",
    "src/application/ebaySingleUnitShipping.ts","src/application/ebayCaptureReport.ts",
    "src/application/ebayOfferReadback.ts","src/application/ebayUnpublishedOffer.ts",
    "scripts/offer-probe/browser.ts","scripts/reviewed-checkout.ts","package-lock.json","drizzle/meta/_journal.json",
  ], pins);
  verify();
  const bytes = privateFile(resolve(directory, "private.env"));
  if (digest(bytes) !== pins.configuration) throw Error();
  const env: NodeJS.ProcessEnv = { ...parse(bytes), NODE_ENV: "development" };
  assertLocalOperatorLaunchEnvironment(env);
  destination(env, pins.database);
  const config = ebayConfig(env);
  const tls = resolve(homedir(), ".local/share/marketplace-posting-app/tls");
  const key = privateFile(resolve(tls, "127.0.0.1-key.pem"));
  const cert = readFileSync(resolve(tls, "127.0.0.1.pem"));
  const x = new X509Certificate(cert);
  if (!x.checkIP("127.0.0.1") || !x.checkPrivateKey(createPrivateKey(key)) ||
      Date.parse(x.validFrom) > Date.now() || Date.parse(x.validTo) < pins.expires) throw Error();

  // Exclusive marker precedes DB access. Never unlink it on failures or restart.
  writeFileSync(resolve(directory, "consumed"), seal, { mode: 0o600, flag: "wx" });
  const pool = openLocalDatabasePool(env, "execution", true);
  const db = drizzle(pool, { schema });
  const auth = betterAuth(authOptions(db, env));
  const reader = openLocalSessionReader(env, true);
  const probe = offerProbe(db, { ...pins, seal, config, plan: draft(pins.listing, pins.version) }, sendOnce, verify);
  const handle = browser(probe, reader.sessionFromHeaders, req => auth.handler(req));
  const pending = new Set<Promise<Response>>();
  const server = createServer({ cert, key, minVersion: "TLSv1.2", maxHeaderSize: 16384, requestTimeout: 15000 },
    async (req, res) => {
      const abort = new AbortController();
      res.once("close", () => { if (!res.writableFinished) abort.abort(); });
      try {
        if (req.socket.remoteAddress !== "127.0.0.1" || !req.url?.startsWith("/") ||
            req.url.startsWith("//") || req.url.includes("\\") || !["POST","GET"].includes(req.method ?? "") ||
            Object.values(req.headersDistinct).some(values => values?.length !== 1)) throw Error();
        const parts: Buffer[] = [];
        let size = 0;
        for await (const part of req) {
          size += part.length;
          if (size > 256 || req.method !== "POST") throw Error();
          parts.push(part);
        }
        const request = new Request(LOCAL_ORIGIN + req.url, { method: req.method, headers: fromNodeHeaders(req.headers),
          body: size ? Buffer.concat(parts) : undefined, signal: abort.signal });
        const task = handle(request);
        pending.add(task);
        const reply = await task.finally(() => pending.delete(task));
        res.statusCode = reply.status;
        reply.headers.forEach((value, name) => { if (name !== "set-cookie") res.setHeader(name,value); });
        res.setHeader("Set-Cookie", reply.headers.getSetCookie());
        res.end(Buffer.from(await reply.arrayBuffer()));
      } catch { res.writeHead(400).end(); }
    });
  const shutdown = () => { probe.halt(); server.close(); };
  pool.on("error", shutdown);
  try {
    await install(db, pins.database);
    if (Date.now() >= pins.expires) throw Error();
    await new Promise<void>((done, fail) => {
      server.once("error", fail);
      server.once("close", done);
      server.listen(3000, "127.0.0.1", () => console.log("Local disposable offer operator ready."));
      process.once("SIGTERM", shutdown);
      process.once("SIGINT", shutdown);
      setTimeout(shutdown, Math.max(1, pins.expires - Date.now())).unref();
    });
    await Promise.allSettled(pending);
    console.log(JSON.stringify(probe.report()));
    if (probe.report().phase !== "observed") process.exitCode = 1;
  } finally {
    shutdown();
    await Promise.all([reader.close(), pool.end()]);
  }
}
