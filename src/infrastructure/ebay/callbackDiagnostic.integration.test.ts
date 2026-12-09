import { createHash, randomBytes, randomUUID } from "node:crypto";
import { mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { betterAuth } from "better-auth";
import { testUtils } from "better-auth/plugins";
import { and, eq } from "drizzle-orm";
import { GET as accepted } from "../../app/api/integrations/ebay/callback/route";
import { GET as declined } from "../../app/api/integrations/ebay/declined/route";
import { EBAY_DISCOVERY_SCOPES, type EbayConfig, type EbayGateway, type EbayTokens } from "../../application/ebayConnection";
import { createEbayConnectionService } from "../../application/ebayConnectionService";
import { authOptions } from "../../auth/options";
import { disposableVerificationDatabase } from "../../test/disposableVerificationDatabase";
import * as schema from "../db/schema";
import { DrizzleEbayConnectionRepository } from "../repositories/drizzleEbayConnectionRepository";
import { armEbayCallbackDiagnostic } from "./callbackDiagnostic";
import { ebayConfig } from "./config";
import { EbayTokenCipher } from "./tokenCipher";

function syntheticAuth(db: Awaited<ReturnType<typeof disposableVerificationDatabase>>["db"], env: NodeJS.ProcessEnv) {
  return betterAuth({ ...authOptions(db, env), plugins: [testUtils()] });
}

const io = vi.hoisted(() => ({
  auth: undefined as ReturnType<typeof syntheticAuth> | undefined,
  db: undefined as undefined | Awaited<ReturnType<typeof disposableVerificationDatabase>>["db"],
  config: undefined as EbayConfig | undefined,
  exchange: vi.fn<EbayGateway["exchange"]>(),
  identity: vi.fn<EbayGateway["identity"]>(),
  forbidden: vi.fn(() => { throw new Error("Unexpected real transport or provider construction"); }),
}));
vi.mock("server-only", () => ({}));
vi.mock("../../auth/server", () => ({ getAuth: () => io.auth }));
vi.mock("../db/client", () => ({ getDatabase: () => io.db }));
vi.mock("@ebay-runtime", () => ({
  ebayRuntime: () => ({ config: io.config, gateway: { exchange: io.exchange, identity: io.identity, refresh: io.forbidden } }),
}));
vi.mock("./ebayClient", () => ({ EbayClient: io.forbidden }));

const origin = "https://127.0.0.1:3000", seller = "a".repeat(64);
const code = "synthetic-callback-code-never-log", token = "synthetic-access-token-never-log", refresh = "synthetic-refresh-never-log";
const tokens: EbayTokens = { accessToken: token, expiresIn: 7200, refreshToken: refresh, refreshExpiresIn: 14400, scopes: [...EBAY_DISCOVERY_SCOPES] };
const hash = (value: string) => createHash("sha256").update(value).digest("hex");
let database: Awaited<ReturnType<typeof disposableVerificationDatabase>>;
let env: NodeJS.ProcessEnv, dir: string, owner: string, first: { id: string; cookie: string }, second: { id: string; cookie: string };
let persisted: Awaited<ReturnType<DrizzleEbayConnectionRepository["connection"]>>;
let repo: DrizzleEbayConnectionRepository;
function files() { return readdirSync(dir).sort(); }
const has = (phase: string, group = "unbound") => files().includes(group + "-" + phase + ".json");
const recordedBound = () => files().filter(file => file.startsWith("bound-"));
const connection = () => repo.connection(owner);
const oauthState = async (state: string) => (await database.db.select({ consumedAt: schema.ebayOauthStates.consumedAt,
  version: schema.ebayOauthStates.connectionVersion, expiry: schema.ebayOauthStates.expiresAt })
  .from(schema.ebayOauthStates).where(and(eq(schema.ebayOauthStates.ownerId, owner), eq(schema.ebayOauthStates.hash, hash(state)))))[0];
function makeRequest(state?: string, opts: { cookie?: string | null; path?: "callback" | "declined"; origin?: string; code?: string | null;
  extra?: string; host?: string; method?: string; forwarded?: string } = {}) {
  const query = new URLSearchParams();
  if (state !== undefined) query.set("state", state);
  if (opts.code !== null) query.set("code", opts.code ?? code);
  for (const [key, value] of new URLSearchParams(opts.extra)) query.append(key, value);
  const cookie = opts.cookie === undefined ? first.cookie : opts.cookie;
  return new Request((opts.origin ?? origin) + "/api/integrations/ebay/" + (opts.path ?? "callback") + "?" + query.toString(), {
    method: opts.method ?? "GET", headers: { host: opts.host ?? "127.0.0.1:3000",
      ...(cookie ? { cookie } : {}),
      ...(opts.forwarded ? { "x-forwarded-host": opts.forwarded } : {}),
    },
  });
}
const service = (now = () => new Date()) => createEbayConnectionService(repo,
  { exchange: io.exchange, identity: io.identity, refresh: io.forbidden },
  new EbayTokenCipher(env.EBAY_CREDENTIAL_ENCRYPTION_KEY), io.config!, now);

function assertNoProvider() { expect(io.exchange).not.toHaveBeenCalled(); expect(io.identity).not.toHaveBeenCalled(); }
async function begin(arm = true, time = new Date()) {
  let armed = false;
  const result = await service(() => time).begin(owner, first.id, "media-discovery",
    arm ? expiry => { armed = armEbayCallbackDiagnostic(env, seller, expiry); } : undefined);
  if (arm) expect(armed).toBe(true);
  return new URL(result).searchParams.get("state")!;
}
async function failedUnconsumed(state: string) {
  expect((await oauthState(state))?.consumedAt).toBeNull();
  const latest = await connection();
  expect(latest?.version).toBe((await oauthState(state))?.version);
  expect(latest?.accessExpiresAt).toBe(persisted?.accessExpiresAt);
  expect(latest?.access).toEqual(persisted?.access);
  expect(latest?.refresh).toEqual(persisted?.refresh);
  expect(recordedBound()).toEqual([]);
  assertNoProvider();
}

beforeAll(async () => { database = await disposableVerificationDatabase(); }, 30_000);
afterAll(async () => { if (database) await database.close(); });
beforeEach(async () => {
  vi.clearAllMocks();
  vi.stubGlobal("fetch", io.forbidden);
  dir = mkdtempSync(join(realpathSync(tmpdir()), "callback-diagnostic-integration-"));
  env = { NODE_ENV: "development", BETTER_AUTH_URL: origin, BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
    GITHUB_CLIENT_ID: "synthetic", GITHUB_CLIENT_SECRET: "synthetic", EBAY_ENVIRONMENT: "sandbox",
    EBAY_SANDBOX_CLIENT_ID: "synthetic", EBAY_SANDBOX_CLIENT_SECRET: "synthetic", EBAY_SANDBOX_RUNAME: "synthetic-runame",
    EBAY_CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString("hex"), DATABASE_URL: database.pool.options.connectionString!,
    STAGE9B_CALLBACK_DIAGNOSTIC_DIR: dir, STAGE9B_PREFLIGHT_HTTPS_LAUNCH: "1", STAGE9B_PREFLIGHT_SELLER_KEY: seller };
  for (const key of ["LOCAL_IMAGE_OPERATOR_ID", "MARKETPLACE_TEST_BUILD", "VERCEL"]) vi.stubEnv(key, undefined);
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  io.db = database.db; io.config = ebayConfig(env);
  const auth = syntheticAuth(database.db, env);
  io.auth = auth;
  const test = (await auth.$context).test;
  owner = (await test.saveUser(test.createUser())).id;
  const login = async () => {
    const created = await test.login({ userId: owner });
    return { id: created.session.id, cookie: created.headers.get("cookie")! };
  };
  first = await login(); second = await login();
  const old = new Date(Date.now() - 3600_000).toISOString();
  const cipher = new EbayTokenCipher(env.EBAY_CREDENTIAL_ENCRYPTION_KEY);
  await database.db.delete(schema.ebayConnections);
  await database.db.insert(schema.ebayConnections).values({ ownerId: owner, id: randomUUID(), version: randomUUID(),
    configHash: io.config.fingerprint, sellerId: seller, sellerLabel: "synthetic-existing-label", status: "connected",
    access: cipher.encrypt("old-synthetic-access", "fixture"), refresh: cipher.encrypt("old-synthetic-refresh", "fixture"),
    accessExpiresAt: old, refreshExpiresAt: new Date(Date.now() + 7200_000).toISOString(), connectedAt: old, scopes: [...EBAY_DISCOVERY_SCOPES] });
  repo = new DrizzleEbayConnectionRepository(database.db);
  persisted = await connection();
  io.exchange.mockResolvedValue(tokens);
  io.identity.mockResolvedValue({ source: "trading-get-user", sellerId: seller, label: "synthetic-new-label" });
});
afterEach(() => {
  expect(io.forbidden).not.toHaveBeenCalled();
  vi.restoreAllMocks(); vi.unstubAllGlobals(); vi.unstubAllEnvs();
  if (dir) rmSync(dir, { recursive: true, force: true });
});

it("records arrival, committed consumption, the two fake provider steps and then a confirmed save", async () => {
  const state = await begin();
  assertNoProvider();
  expect(first.id).not.toBe(second.id);
  const waitingVersion = (await oauthState(state))!.version;
  io.exchange.mockImplementationOnce(async () => {
    expect(has("accepted-route-entered")).toBe(true);
    expect(has("state-consumed", "bound")).toBe(true);
    expect((await oauthState(state))?.consumedAt).not.toBeNull();
    expect((await connection())?.version).toBe(waitingVersion);
    expect(has("saved", "bound")).toBe(false);
    return tokens;
  });
  io.identity.mockImplementationOnce(async () => {
    expect(has("exchange-returned", "bound")).toBe(true);
    expect(has("saved", "bound")).toBe(false);
    return { source: "trading-get-user", sellerId: seller, label: "synthetic-new-label" };
  });
  const response = await accepted(makeRequest(state, { extra: "unrelated=synthetic-query-never-log" }));
  expect(response.status).toBe(303);
  expect(response.headers.get("location")).toBe(origin + "/settings/integrations/ebay?result=connected");
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(recordedBound()).toEqual([
    "bound-exchange-returned.json", "bound-exchange-started.json", "bound-get-user-started.json", "bound-get-user-verified.json",
    "bound-save-started.json", "bound-saved.json", "bound-state-consumed.json",
  ]);
  expect(io.exchange).toHaveBeenCalledExactlyOnceWith(code);
  expect(io.identity).toHaveBeenCalledExactlyOnceWith(token);
  const saved = await connection();
  expect(saved?.version).not.toBe(waitingVersion);
  expect(saved?.accessExpiresAt).not.toBe(persisted?.accessExpiresAt);
  const observations = files().map(file => readFileSync(join(dir, file), "utf8")).join("\n");
  for (const secret of [state, hash(state), first.cookie, first.id, owner, seller, waitingVersion, code, token, refresh,
    "synthetic-query-never-log", "synthetic-new-label", "https://", "result=connected"]) expect(observations).not.toContain(secret);
});

it("keeps preview, origin, malformed state, duplicate parameters and provider errors unbound", async () => {
  const state = await begin();
  expect((await accepted(makeRequest(state, { method: "HEAD" }))).status).toBe(405);
  expect((await accepted(makeRequest(state, { origin: "http://127.0.0.1:3000" }))).status).toBe(400);
  expect((await accepted(makeRequest(state, { origin: "https://localhost:3000" }))).status).toBe(400);
  expect((await accepted(makeRequest(state, { forwarded: "other.invalid" }))).status).toBe(400);
  expect((await accepted(makeRequest(state, { extra: "code=duplicate" }))).status).toBe(400);
  expect((await accepted(makeRequest("malformed-secret"))).status).toBe(400);
  expect((await accepted(makeRequest(state, { extra: "error=synthetic-provider-error" }))).status).toBe(303);
  for (const phase of ["accepted-route-entered", "method-refused", "origin-refused", "parameters-refused", "state-invalid", "provider-error"]) {
    expect(has(phase)).toBe(true);
  }
  await failedUnconsumed(state);
});

it("distinguishes missing authentication from a different real session for the same owner", async () => {
  const state = await begin();
  const missing = await accepted(makeRequest(state, { cookie: null }));
  expect(missing.headers.get("location")).toContain("result=session-required");
  expect(has("session-missing")).toBe(true);
  const wrong = await accepted(makeRequest(state, { cookie: second.cookie }));
  expect(wrong.headers.get("location")).toContain("result=failed");
  expect(has("session-verified")).toBe(true);
  expect(has("state-consumption-unconfirmed")).toBe(true);
  await failedUnconsumed(state);
});

it("does not claim a valid unrelated state from a different issuance window", async () => {
  const time = new Date();
  const oldState = await begin(true, time);
  const laterState = await begin(false, new Date(time.getTime() + 1));
  const response = await accepted(makeRequest(laterState));
  expect(response.headers.get("location")).toContain("result=connected");
  expect(has("state-outside-window")).toBe(true);
  expect(recordedBound()).toEqual([]);
  expect(await oauthState(oldState)).toBeUndefined();
  expect(io.exchange).toHaveBeenCalledTimes(1);
  expect(io.identity).toHaveBeenCalledTimes(1);
});

it("records a decline without state separately, then a valid decline without any provider call", async () => {
  const state = await begin();
  expect((await declined(makeRequest(undefined, { path: "declined", code: null }))).headers.get("location")).toContain("result=denied");
  expect(has("decline-without-state")).toBe(true);
  await failedUnconsumed(state);
  expect((await declined(makeRequest(state, { path: "declined", code: null }))).headers.get("location")).toContain("result=denied");
  expect((await oauthState(state))?.consumedAt).not.toBeNull();
  expect(recordedBound()).toEqual(["bound-denied.json", "bound-state-consumed.json"]);
  expect((await connection())?.access).toEqual(persisted?.access);
  assertNoProvider();
});

it("separates an expired state refusal from the later missing-code stage", async () => {
  const state = await begin();
  const expiresAt = (await oauthState(state))!.expiry;
  await database.db.update(schema.ebayOauthStates).set({ expiresAt: new Date(0).toISOString() }).where(eq(schema.ebayOauthStates.hash, hash(state)));
  expect((await accepted(makeRequest(state))).headers.get("location")).toContain("result=failed");
  expect(has("state-consumption-unconfirmed")).toBe(true);
  await failedUnconsumed(state);
  await database.db.update(schema.ebayOauthStates).set({ expiresAt }).where(eq(schema.ebayOauthStates.hash, hash(state)));
  expect((await accepted(makeRequest(state, { code: null }))).headers.get("location")).toContain("result=failed");
  expect(recordedBound()).toEqual(["bound-code-refused.json", "bound-state-consumed.json"]);
  assertNoProvider();
});

it("records only one consuming callback under concurrency and never reopens on replay", async () => {
  const state = await begin();
  const results = await Promise.all([accepted(makeRequest(state)), accepted(makeRequest(state))]);
  expect(results.map(r => r.headers.get("location")?.split("result=")[1]).sort()).toEqual(["connected", "failed"]);
  const finished = readFileSync(join(dir, "bound-saved.json"), "utf8");
  expect((await accepted(makeRequest(state))).headers.get("location")).toContain("result=failed");
  expect(readFileSync(join(dir, "bound-saved.json"), "utf8")).toBe(finished);
  expect(io.exchange).toHaveBeenCalledTimes(1);
  expect(io.identity).toHaveBeenCalledTimes(1);
});

it.each(["exchange-failed", "get-user-failed", "seller-mismatch", "save-unconfirmed"] as const)(
  "marks %s but does not report a save or divulge the synthetic error", async phase => {
    const state = await begin(), secret = "synthetic-provider-or-db-error-never-log";
    if (phase === "exchange-failed") io.exchange.mockRejectedValueOnce(new Error(secret));
    if (phase === "get-user-failed") io.identity.mockRejectedValueOnce(new Error(secret));
    if (phase === "seller-mismatch") io.identity.mockResolvedValueOnce({ source: "trading-get-user", sellerId: "b".repeat(64), label: "wrong-synthetic" });
    if (phase === "save-unconfirmed") {
      // A concurrent local version change makes the real PostgreSQL UPDATE fail its CAS.
      io.identity.mockImplementationOnce(async () => {
        await database.db.update(schema.ebayConnections).set({ version: randomUUID() }).where(eq(schema.ebayConnections.ownerId, owner));
        return { source: "trading-get-user", sellerId: seller, label: "synthetic-new" };
      });
    }
    const response = await accepted(makeRequest(state));
    expect(response.headers.get("location")).toContain("result=failed");
    expect(has(phase, "bound")).toBe(true);
    expect(has("saved", "bound")).toBe(false);
    expect((await oauthState(state))?.consumedAt).not.toBeNull();
    expect((await connection())?.access).toEqual(persisted?.access);
    expect(readFileSync(join(dir, "bound-" + phase + ".json"), "utf8")).not.toContain(secret);
    expect(io.exchange).toHaveBeenCalledTimes(1);
    expect(io.identity).toHaveBeenCalledTimes(phase === "exchange-failed" ? 0 : 1);
  },
);

it("preserves ordinary callback behavior with the diagnostic disabled", async () => {
  vi.stubEnv("STAGE9B_CALLBACK_DIAGNOSTIC_DIR", undefined);
  const state = await begin(false);
  expect((await accepted(makeRequest(state))).headers.get("location")).toContain("result=connected");
  expect(files()).toEqual([]);
  expect(io.exchange).toHaveBeenCalledTimes(1);
  expect(io.identity).toHaveBeenCalledTimes(1);
});


it("never equates a lost write acknowledgement with a confirmed save", async () => {
  const state = await begin();
  const update = DrizzleEbayConnectionRepository.prototype.connect;
  vi.spyOn(DrizzleEbayConnectionRepository.prototype, "connect").mockImplementationOnce(async function (this: DrizzleEbayConnectionRepository, ...args) {
    await update.apply(this, args);
    throw Error("synthetic lost acknowledgement");
  });
  const response = await accepted(makeRequest(state));
  expect(response.headers.get("location")).toContain("result=failed");
  expect((await connection())?.accessExpiresAt).not.toBe(persisted?.accessExpiresAt);
  expect(has("save-unconfirmed", "bound")).toBe(true);
  expect(has("saved", "bound")).toBe(false);
  expect(io.exchange).toHaveBeenCalledTimes(1);
  expect(io.identity).toHaveBeenCalledTimes(1);
});
