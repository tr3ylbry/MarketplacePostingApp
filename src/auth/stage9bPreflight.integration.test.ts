import { randomBytes, randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import { testUtils } from "better-auth/plugins";
import { eq } from "drizzle-orm";
import { authOptions } from "./options";
import { disposableVerificationDatabase } from "../test/disposableVerificationDatabase";
import { EBAY_DISCOVERY_SCOPES } from "../application/ebayConnection";
import { ebayConfig } from "../infrastructure/ebay/config";
import * as schema from "../infrastructure/db/schema";
import { HEAD, GET } from "../app/api/operator/stage9b-preflight/route";

const origin = "https://127.0.0.1:3000";
const path = "/api/operator/stage9b-preflight";
const seller = "a".repeat(64);
const forbidden = vi.hoisted(() => vi.fn(() => { throw Error("Provider access is forbidden"); }));
vi.mock("../infrastructure/ebay/ebayClient", () => forbidden());
vi.mock("../infrastructure/ebay/tokenCipher", () => forbidden());
vi.mock("../infrastructure/ebay/captureClient", () => forbidden());
vi.mock("../infrastructure/storage/captureSource", () => forbidden());
vi.mock("@vercel/blob", () => forbidden());
let database: Awaited<ReturnType<typeof disposableVerificationDatabase>>;
let settings: NodeJS.ProcessEnv, owner: string, sessionId: string, cookie: string;
const future = (ms: number) => new Date(Date.now() + ms).toISOString();
function request(value: string | null = cookie, extra: Record<string, string> = {}, url = origin + path, method = "GET") {
  return new Request(url, { method, headers: { host: "127.0.0.1:3000", "sec-fetch-site": "none", "sec-fetch-mode": "navigate", "sec-fetch-dest": "document",
    "sec-fetch-user": "?1", ...(value ? { cookie: value } : {}), ...extra } });
}
async function snapshot() {
  const { rows } = await database.pool.query(`SELECT (SELECT jsonb_agg(s ORDER BY id) FROM sessions s) AS sessions,
    (SELECT jsonb_agg(c ORDER BY owner_id) FROM ebay_connections c) AS connections,
    (SELECT count(*) FROM ebay_oauth_states) AS oauth, (SELECT count(*) FROM ebay_real_media_attempts) AS attempts`);
  return rows;
}
beforeAll(async () => { database = await disposableVerificationDatabase(); }, 30_000);
afterAll(async () => { if (database) await database.close(); });
beforeEach(async () => {
  forbidden.mockClear(); vi.stubGlobal("fetch", forbidden);
  settings = { NODE_ENV: "development", STAGE9B_PREFLIGHT: "1", STAGE9B_PREFLIGHT_HTTPS_LAUNCH: "1", STAGE9B_PREFLIGHT_SELLER_KEY: seller,
    DATABASE_URL: database.pool.options.connectionString!, BETTER_AUTH_URL: origin,
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"), GITHUB_CLIENT_ID: "synthetic", GITHUB_CLIENT_SECRET: "synthetic",
    EBAY_ENVIRONMENT: "sandbox", EBAY_SANDBOX_CLIENT_ID: "synthetic", EBAY_SANDBOX_CLIENT_SECRET: "synthetic", EBAY_SANDBOX_RUNAME: "synthetic-runame" };
  const auth = betterAuth({ ...authOptions(database.db, settings), plugins: [testUtils()] });
  const test = (await auth.$context).test;
  owner = (await test.saveUser(test.createUser())).id;
  const login = await test.login({ userId: owner }); sessionId = login.session.id; cookie = login.headers.get("cookie")!;
  const envelope = { ciphertext: "synthetic", iv: "synthetic", tag: "synthetic", keyVersion: 1 as const };
  await database.db.delete(schema.ebayConnections);
  await database.db.insert(schema.ebayConnections).values({ ownerId: owner, id: randomUUID(), version: randomUUID(),
    configHash: ebayConfig(settings).fingerprint, status: "connected", sellerId: seller, sellerLabel: "Synthetic seller",
    access: envelope, refresh: envelope, accessExpiresAt: future(3_600_000), refreshExpiresAt: future(7_200_000),
    scopes: [...EBAY_DISCOVERY_SCOPES], connectedAt: future(0) });
  for (const [key, value] of Object.entries(settings)) vi.stubEnv(key, value);
});
afterEach(() => { expect(forbidden).not.toHaveBeenCalled(); vi.unstubAllEnvs(); vi.unstubAllGlobals(); });

it("returns only eligibility flags from an existing signed browser request and never renews an old live session", async () => {
  const old = new Date(Date.now() - 2 * 86400000);
  // A one-hour remaining lifetime puts this live session in Better Auth's renewal window.
  await database.db.update(schema.sessions).set({ updatedAt: old, createdAt: old, expiresAt: new Date(future(3_600_000)) })
    .where(eq(schema.sessions.id, sessionId));
  const before = await snapshot();
  const response = await GET(request());
  expect(response.status).toBe(200);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.has("set-cookie")).toBe(false);
  expect(await response.json()).toEqual({ signedSession: true, intendedSeller: true, exactGrant: true, accessAtLeast150Seconds: true, refreshLive: true });
  expect(await snapshot()).toEqual(before);
});

it("rejects an expired signed session without deleting it or reissuing a cookie", async () => {
  await database.db.update(schema.sessions).set({ expiresAt: new Date(0) }).where(eq(schema.sessions.id, sessionId));
  const before = await snapshot();
  const expired = await GET(request());
  expect(expired.status).toBe(401); expect(expired.headers.has("set-cookie")).toBe(false);
  expect(await expired.json()).toEqual({ signedSession: false });
  expect(await GET(request(null))).toMatchObject({ status: 401 });
  expect(await snapshot()).toEqual(before);
});

it("never reports another owner's eligible connection for a genuine signed session", async () => {
  const auth = betterAuth({ ...authOptions(database.db, settings), plugins: [testUtils()] });
  const test = (await auth.$context).test;
  const other = await test.saveUser(test.createUser());
  const login = await test.login({ userId: other.id });
  const res = await GET(request(login.headers.get("cookie")));
  expect(res.status).toBe(409);
  expect(await res.json()).toEqual({ signedSession: true, intendedSeller: false, exactGrant: null, accessAtLeast150Seconds: null, refreshLive: null });
});

it("does not return grant or lifetime flags for a different seller pin on the signed-in owner's connection", async () => {
  vi.stubEnv("STAGE9B_PREFLIGHT_SELLER_KEY", "b".repeat(64));
  const response = await GET(request());
  expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ signedSession: true, intendedSeller: false, exactGrant: null, accessAtLeast150Seconds: null, refreshLive: null });
});

it.each([
  { STAGE9B_PREFLIGHT: undefined }, { STAGE9B_PREFLIGHT_HTTPS_LAUNCH: undefined }, { NODE_ENV: "production" }, { VERCEL: "1" },
  { BETTER_AUTH_URL: "http://127.0.0.1:3000" }, { STAGE9B_PREFLIGHT_SELLER_KEY: undefined }, { LOCAL_IMAGE_OPERATOR_ID: "anything" },
])("is not available in disallowed mode %j", async env => {
  for (const [key, value] of Object.entries(env)) vi.stubEnv(key, value);
  vi.stubEnv("DATABASE_URL", "deliberately-invalid");
  expect((await GET(request())).status).toBe(404);
});

it("rejects foreign origin, HTTP, query parameters, mismatched proxy headers, HEAD and missing browser metadata", async () => {
  for (const req of [request(cookie, { "sec-fetch-site": "cross-site" }), request(cookie, { origin: "https://other.invalid" }), request(cookie, { "x-forwarded-host": "other.invalid" }),
    request(cookie, { "x-forwarded-for": "192.0.2.1" }), request(cookie, { "sec-fetch-user": "" }), request(cookie, {}, origin + path + "?seller=x"),
    request(cookie, {}, "http://127.0.0.1:3000" + path)]) expect((await GET(req)).status).toBe(404);
  expect(HEAD().status).toBe(405);
});

it("distinguishes an exact-grant failure, insufficient access lifetime and expired refresh without mutation", async () => {
  await database.db.update(schema.ebayConnections).set({ scopes: [...EBAY_DISCOVERY_SCOPES, EBAY_DISCOVERY_SCOPES[0]],
    accessExpiresAt: future(145_000), refreshExpiresAt: future(-1_000) }).where(eq(schema.ebayConnections.ownerId, owner));
  const before = await snapshot();
  const response = await GET(request()); expect(response.status).toBe(409);
  expect(await response.json()).toEqual({ signedSession: true, intendedSeller: true, exactGrant: false, accessAtLeast150Seconds: false, refreshLive: false });
  expect(await snapshot()).toEqual(before);
});
