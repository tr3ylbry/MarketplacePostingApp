import { randomBytes, randomUUID } from "node:crypto";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { setTimeout as pause } from "node:timers/promises";
import { betterAuth } from "better-auth";
import { testUtils } from "better-auth/plugins";
import { eq, sql } from "drizzle-orm";
import sharp from "sharp";
import { runImageVerificationTool } from "../../../scripts/ebay-image-verification";
import { verificationFixtureTitle } from "../../../scripts/image-verification-context";
import * as accounting from "../../../scripts/primary-feasibility-accounting";
import type { PrimaryExecutionPlan } from "../../../scripts/primary-feasibility-plan";
import { OPERATOR_ROOT, PRIMARY_OPERATOR_REQUIRED_FILES } from "../../../scripts/reviewed-checkout";
import { EBAY_DISCOVERY_SCOPES } from "../../application/ebayConnection";
import { IMAGE_VERIFICATION_POLICY, VerificationPersistenceError } from "../../application/ebayImageVerificationPersistence";
import { mediaSessionHash, realMediaDigest } from "../../application/ebayRealMedia";
import { createImageService } from "../../application/imageService";
import { acquirePhotoCapacity, releasePhotoCapacity } from "../../application/photoCapacity";
import { authOptions } from "../../auth/options";
import { diagnosticImageWire, SYNTHETIC_MAXIMUM, SYNTHETIC_PRIMARY } from "../../test/diagnosticImageWire";
import { disposableVerificationDatabase } from "../../test/disposableVerificationDatabase";
import { listingFixture } from "../../test/fixtures";
import { imageWireResponse } from "../../test/imageDownloaderFixtures";
import { privateTerminal } from "../../test/privateTerminal";
import { MemoryImageStorage } from "../../test/storage/memoryImageStorage";
import * as schema from "../db/schema";
import { DrizzleEbayImageVerificationRepository } from "../repositories/drizzleEbayImageVerificationRepository";
import { DrizzleEbayRealMediaRepository } from "../repositories/drizzleEbayRealMediaRepository";
import { DrizzleImageRepository } from "../repositories/drizzleImageRepository";
import { DrizzleListingRepository } from "../repositories/drizzleListingRepository";
import * as comparison from "../storage/ordinaryRgbComparison";
import { PHOTO_RECIPE, photoTransformer } from "../storage/photoDerivative/transformPhoto";
import { generateVerificationFixture } from "../storage/verificationFixture";
import { ebayConfig } from "./config";
import * as freshImage from "./freshImageCapture";
import { mediaRuntime } from "./mediaRuntime";
import { EbayTokenCipher } from "./tokenCipher";

const fake = vi.hoisted(() => ({ git: vi.fn(), blob: vi.fn() }));
vi.mock("server-only", () => ({}));
vi.mock("dotenv", () => { throw Error("Private environment forbidden."); });
vi.mock("@vercel/blob", () => ({ get: fake.blob }));
vi.mock("./ebayClient", () => { throw Error("OAuth, refresh and identity paths forbidden."); });
vi.mock("node:child_process", () => ({
  execFileSync: fake.git, spawn: () => { throw Error("Process launch forbidden."); },
}));
vi.mock("./imageAddressSetPolicy", async original => {
  const actual = await original<typeof import("./imageAddressSetPolicy")>();
  return { ...actual, inspectImageAddressSet: (...args: Parameters<typeof actual.inspectImageAddressSet>) => {
    const result = actual.inspectImageAddressSet(...args);
    return result.candidate ? { ...result, candidate: { address: "127.0.0.1", family: 4 } } : result;
  } };
});

let isolated: Awaited<ReturnType<typeof disposableVerificationDatabase>>;
let wire: Awaited<ReturnType<typeof diagnosticImageWire>>;
let env: NodeJS.ProcessEnv, cookie: string, foreignCookie: string, sessionId: string, temp: string;
let generated: Buffer, submitted: Buffer, plan: PrimaryExecutionPlan;
const head = "a".repeat(40), tree = "b".repeat(40);
const parentTable = schema.ebayRealMediaAttempts, childTable = schema.ebayImageVerifications;
const parents = () => isolated.db.select().from(parentTable).where(eq(parentTable.ownerId, plan.binding.ownerId));
const children = () => isolated.db.select().from(childTable).where(eq(childTable.ownerId, plan.binding.ownerId));
const connection = () => isolated.db.select().from(schema.ebayConnections).where(eq(schema.ebayConnections.ownerId, plan.binding.ownerId));
function zeroWire() {
  expect(wire.posts).toHaveLength(0);
  expect(wire.image.requests).toHaveLength(0);
}
async function run(selected = plan, session = cookie, options: { seal?: string; approval?: string; env?: NodeJS.ProcessEnv } = {}) {
  const content = JSON.stringify(selected), seal = realMediaDigest(content);
  const file = join(temp, randomUUID());
  await writeFile(file, content, { flag: "wx", mode: 0o600 });
  const terminal = privateTerminal();
  let finished = false, submittedCookie = false, confirmed = false;
  const operation = runImageVerificationTool(
    ["--approve-primary-one-post-one-get", "--approval-bundle", file, "--bundle-sha256", options.seal ?? seal],
    options.env ?? env, terminal.terminal,
  ).finally(() => { finished = true; });
  try {
    const deadline = performance.now() + 6000;
    while (!finished && !confirmed && performance.now() < deadline) {
      if (!submittedCookie && terminal.text().includes("from the LOCAL HTTPS app")) {
        submittedCookie = true;
        terminal.send(session); terminal.submit();
      } else if (submittedCookie && terminal.text().includes("To confirm this exact bundle")) {
        confirmed = true;
        terminal.send(options.approval ?? "approve:" + seal); terminal.submit();
      } else await pause(5);
    }
    expect(finished || confirmed).toBe(true);
    const exit = await operation;
    const text = terminal.text();
    expect(terminal.input.isRaw).toBe(false);
    expect(text).not.toContain(session);
    expect(text).not.toMatch(/opaque=|image%41|maximum%42|synthetic-access-value|synthetic-refresh-value|synthetic-blob-token|ciphertext|postgresql:\/\//);
    const json = text.split("\n").find(line => line.startsWith("{"));
    expect(json).toBeDefined();
    return { exit, report: JSON.parse(json!), confirmed, submittedCookie };
  } finally {
    if (!finished) { terminal.send("\x03"); process.emit("SIGINT", "SIGINT"); }
    await operation;
  }
}

beforeAll(async () => { isolated = await disposableVerificationDatabase(); }, 30_000);
beforeEach(async () => {
  const { db, pool } = isolated;
  wire = await diagnosticImageWire(Number(new URL(pool.options.connectionString!).port || 5432));
  temp = await mkdtemp(join(tmpdir(), "marketplace-primary-entry-"));
  fake.blob.mockReset(); fake.git.mockReset();
  env = { NODE_ENV: "development", DATABASE_URL: pool.options.connectionString, BETTER_AUTH_URL: "https://127.0.0.1:3000",
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"), GITHUB_CLIENT_ID: "synthetic", GITHUB_CLIENT_SECRET: "synthetic",
    EBAY_ENVIRONMENT: "sandbox", EBAY_SANDBOX_CLIENT_ID: "synthetic-app", EBAY_SANDBOX_CLIENT_SECRET: "synthetic-secret",
    EBAY_SANDBOX_RUNAME: "synthetic-ru-name", EBAY_CREDENTIAL_ENCRYPTION_KEY: randomBytes(32).toString("hex"),
    BLOB_READ_WRITE_TOKEN: "synthetic-blob-token" };
  const auth = betterAuth({ ...authOptions(db, env), plugins: [testUtils()] });
  const helper = (await auth.$context).test;
  const ownerId = (await helper.saveUser(helper.createUser())).id;
  const foreign = (await helper.saveUser(helper.createUser())).id;
  const login = await helper.login({ userId: ownerId });
  cookie = login.headers.get("cookie")!; sessionId = login.session.id;
  foreignCookie = (await helper.login({ userId: foreign })).headers.get("cookie")!;
  const { bytes, sourceDigest } = await generateVerificationFixture();
  generated = bytes;
  const derivative = await photoTransformer.transform(generated, "image/png", new AbortController().signal, performance.now() + 5000);
  submitted = derivative.bytes;
  const listings = new DrizzleListingRepository(db);
  const listing = await listings.create(ownerId, { ...listingFixture(), title: verificationFixtureTitle(sourceDigest) });
  const storage = new MemoryImageStorage(), service = createImageService(new DrizzleImageRepository(db), storage);
  const upload = await service.prepare(ownerId, listing.id, { filename: "generated.png", contentType: "image/png", size: generated.length });
  const pathname = storage.uploads.get(upload.imageId)!.pathname;
  const objectBytes = Buffer.from(generated);
  storage.objects.set(pathname, { bytes: objectBytes, type: "image/png" });
  await service.finalize(ownerId, listing.id, upload.imageId);
  const seller = realMediaDigest(ownerId), id = randomUUID(), version = randomUUID(), config = ebayConfig(env);
  const cipher = new EbayTokenCipher(env.EBAY_CREDENTIAL_ENCRYPTION_KEY!);
  const credential = (kind: "access" | "refresh") => cipher.encrypt("synthetic-" + kind + "-value",
    JSON.stringify(["ebay-oauth-v1", kind, ownerId, "sandbox", id, config.fingerprint, seller]));
  await db.insert(schema.ebayConnections).values({ ownerId, id, version, configHash: config.fingerprint,
    status: "connected", sellerId: seller, sellerLabel: "Synthetic seller", scopes: [...EBAY_DISCOVERY_SCOPES],
    access: credential("access"), refresh: credential("refresh"), connectedAt: sql`clock_timestamp()`,
    accessExpiresAt: sql`clock_timestamp()+interval '1 hour'`, refreshExpiresAt: sql`clock_timestamp()+interval '1 day'` });
  const { mediaGrant, accessExpiresAt, ...binding } = await new DrizzleEbayRealMediaRepository(db).snapshot(ownerId, listing.id, upload.imageId);
  expect(mediaGrant && accessExpiresAt).toBeTruthy();
  plan = { mode: "primary-feasibility-manual-v1", requestCeiling: 2, fixtureReadCeiling: 1,
    checkout: { head, tree, lockfile: realMediaDigest(await readFile("package-lock.json")) }, database: isolated.name,
    binding: { ...binding, imageOrder: 0 }, sessionHash: mediaSessionHash(ownerId, sessionId),
    sourceDigest, derivativeDigest: derivative.derivativeDigest, derivativeRecipe: PHOTO_RECIPE,
    comparisonRecipe: comparison.ORDINARY_RGB_RECIPE };
  fake.git.mockImplementation((_exe: string, args: string[]) => {
    if (args[0] === "rev-parse") return args[1] === "HEAD" ? head : args[1] === "HEAD^{tree}" ? tree : OPERATOR_ROOT;
    if (args[0] === "ls-tree") return PRIMARY_OPERATOR_REQUIRED_FILES.join("\n");
    if (args[0] === "ls-files") return args[1] === "-v" ? PRIMARY_OPERATOR_REQUIRED_FILES.map(path => "H " + path).join("\n") : "";
    if (args[0] === "status") return "";
    throw Error("Unexpected process request.");
  });
  fake.blob.mockImplementation(async (path: string, opts: Record<string, unknown>) => {
    expect(path).toBe(pathname);
    expect(opts).toMatchObject({ token: "synthetic-blob-token", access: "private", useCache: false });
    expect(opts).not.toHaveProperty("oidcToken");
    expect((await pool.query("SELECT provider_retain_until>clock_timestamp() AS retained FROM listing_images WHERE id=$1", [upload.imageId])).rows[0].retained).toBe(true);
    const transactions = await pool.query("SELECT count(*)::int AS n FROM pg_stat_activity WHERE datname=current_database() AND state='idle in transaction'");
    expect(transactions.rows[0].n).toBe(0);
    return { statusCode: 200, blob: { pathname: path, size: objectBytes.length, contentType: "image/png" },
      stream: new ReadableStream<Uint8Array>({ start(controller) { controller.enqueue(Uint8Array.from(objectBytes)); controller.close(); } }) };
  });
  wire.response.before = async (request, body) => {
    const boundary = /boundary=(.+)$/.exec(request.headers["content-type"]!)![1];
    expect(request.headers.authorization).toBe("Bearer synthetic-access-value");
    expect(body.subarray(body.indexOf("\r\n\r\n") + 4, -Buffer.byteLength("\r\n--" + boundary + "--\r\n"))).toEqual(submitted);
  };
  wire.response.image = socket => { socket.end(imageWireResponse(submitted)); };
});
afterEach(async () => {
  try {
    expect(await isolated.db.select().from(schema.ebayRealMediaReceipts)).toEqual([]);
    expect(await isolated.db.select().from(schema.ebayRealMediaAssociations)).toEqual([]);
    expect(await isolated.db.select().from(schema.ebayOauthStates)).toEqual([]);
    expect(mediaRuntime()).toEqual({ enabled: false });
  } finally {
    submitted?.fill(0); generated?.fill(0);
    try { await wire?.close(); } finally { if (temp) await rm(temp, { recursive: true, force: true }); }
  }
});
afterAll(async () => { await isolated?.close(); });

it.each(["exact", "lossless PNG"])("runs one bound primary POST/GET for %s samples and refuses replay", async format => {
  const before = await connection();
  const sessionBefore = await isolated.db.select().from(schema.sessions).where(eq(schema.sessions.id, sessionId));
  const response = format === "exact" ? submitted : await sharp(submitted).png({ compressionLevel: 0 }).toBuffer();
  if (format !== "exact") expect(response.equals(submitted)).toBe(false);
  wire.response.image = socket => { socket.end(imageWireResponse(response)); };
  const result = await run();
  expect(result).toMatchObject({ exit: 0, confirmed: true, report: { mode: "primary-feasibility-manual-v1", target: "imageUrl",
    state: "unknown", associated: false, feasibility: "match", acknowledgement: "recorded", operationSettled: true,
    fixtureReadAttempts: 1, requests: { ceiling: 2, postIntent: true, getIntent: true, postStatus: 201, boundedGetStatus: 200, accounting: "recorded" },
    comparison: { verdict: "match", fullRgbDecode: "confirmed", dimensions: { width: 500, height: 600 } } } });
  const request = wire.image.requests[0].toString();
  expect(request).toContain("GET " + new URL(SYNTHETIC_PRIMARY).pathname + new URL(SYNTHETIC_PRIMARY).search + " HTTP/1.1\r\n");
  expect(request).not.toMatch(/\r\n(?:authorization|cookie|referer):/i);
  expect(await connection()).toEqual(before);
  expect(await isolated.db.select().from(schema.sessions).where(eq(schema.sessions.id, sessionId))).toEqual(sessionBefore);
  const [parent] = await parents(), [child] = await children();
  expect(parent).toMatchObject({ state: "unknown", operation: "capture-only", sourceDigest: plan.sourceDigest, derivativeDigest: plan.derivativeDigest });
  expect(child).toMatchObject({ ...IMAGE_VERIFICATION_POLICY, phase: "intent-recorded", uploadAttemptId: parent.id });
  expect((await run()).exit).toBe(1);
  expect(await parents()).toHaveLength(1);
  expect(await children()).toHaveLength(1);
  expect(fake.blob).toHaveBeenCalledTimes(1);
  expect(wire.posts).toHaveLength(1);
  expect(wire.image.requests).toHaveLength(1);
});

it.each([undefined, null, "https://untrusted.invalid/synthetic.png"])("never substitutes a valid maximum field for a refused primary (%s)", async imageUrl => {
  wire.response.body = () => JSON.stringify({ imageUrl, maxDimensionImageUrl: SYNTHETIC_MAXIMUM,
    expirationDate: new Date(Date.now() + 60_000).toISOString() });
  expect(await run()).toMatchObject({ exit: 1, report: { feasibility: "not-accepted", comparison: null,
    requests: { postIntent: true, postStatus: 201, getIntent: false, boundedGetStatus: null } } });
  expect(wire.posts).toHaveLength(1);
  expect(wire.image.requests).toHaveLength(0);
});

it.each(["changed pixel", "334×400"])("refuses %s without accepting the bounded GET", async kind => {
  const compare = vi.spyOn(comparison, "compareOrdinaryRgb");
  let response: Buffer;
  if (kind === "334×400") {
    response = await sharp(submitted).resize(334, 400).png().toBuffer();
  } else {
    const { data, info } = await sharp(submitted).removeAlpha().raw().toBuffer({ resolveWithObject: true });
    data[0] ^= 1;
    response = await sharp(data, { raw: info }).png().toBuffer();
    data.fill(0);
  }
  wire.response.image = socket => { socket.end(imageWireResponse(response)); };
  expect(await run()).toMatchObject({ exit: 1, report: { feasibility: "not-accepted",
    requests: { postStatus: 201, boundedGetStatus: 200 }, comparison: { verdict: "refused",
      reason: kind === "334×400" ? "geometry" : "pixels", fullRgbDecode: kind === "334×400" ? "not-confirmed" : "confirmed",
      dimensions: kind === "334×400" ? { width: 334, height: 400 } : { width: 500, height: 600 } } } });
  expect(compare).toHaveBeenCalledTimes(kind === "334×400" ? 0 : 1);
  expect(wire.posts).toHaveLength(1);
  expect(wire.image.requests).toHaveLength(1);
});

it("keeps a late recorded HTTP 200 after cancellation without running comparison or permitting replay", async () => {
  const compare = vi.spyOn(comparison, "compareOrdinaryRgb"), real = freshImage.downloadFreshImage;
  vi.spyOn(freshImage, "downloadFreshImage").mockImplementationOnce(async (...args) => {
    const op = await real(...args);
    return { ...op, result: op.result.then(value => {
      process.emit("SIGINT", "SIGINT");
      return value;
    }) };
  });
  expect(await run()).toMatchObject({ exit: 1, report: { feasibility: "not-accepted", state: "unknown", associated: false,
    operationSettled: true, resultSettlement: "unsettled", reason: "cancelled", comparison: null,
    requests: { postIntent: true, getIntent: true, postStatus: 201, boundedGetStatus: 200, accounting: "recorded" } } });
  expect(compare).not.toHaveBeenCalled();
  expect((await run()).exit).toBe(1);
  expect(fake.blob).toHaveBeenCalledTimes(1);
  expect(wire.posts).toHaveLength(1);
  expect(wire.image.requests).toHaveLength(1);
});

it("does not report a match if cancellation arrives during settled accounting", async () => {
  const read = accounting.readPrimaryFeasibilityAccounting;
  vi.spyOn(accounting, "readPrimaryFeasibilityAccounting").mockImplementationOnce(async (...args) => {
    const retained = await read(...args);
    process.emit("SIGINT", "SIGINT");
    return retained;
  });
  expect(await run()).toMatchObject({ exit: 1, report: { feasibility: "not-accepted", operationSettled: true,
    resultSettlement: "settled", reason: "cancelled", comparison: { verdict: "inconclusive", reason: "cancelled" },
    requests: { postIntent: true, getIntent: true, postStatus: 201, boundedGetStatus: 200 } } });
});

it("holds capacity and the command open through the cancelled comparison's actual settlement", async () => {
  let enter!: () => void, release!: () => void;
  const entered = new Promise<void>(done => { enter = done; });
  const held = new Promise<void>(done => { release = done; });
  const original = comparison.compareOrdinaryRgb;
  vi.spyOn(comparison, "compareOrdinaryRgb").mockImplementationOnce(async (...args) => {
    const result = await original(...args);
    enter();
    await held;
    return result;
  });
  let finished = false;
  const running = run().finally(() => { finished = true; });
  try {
    await Promise.race([entered, running.then(() => { throw Error("Comparison not reached."); })]);
    process.emit("SIGINT", "SIGINT");
    const spare = acquirePhotoCapacity();
    try { expect(() => acquirePhotoCapacity()).toThrow(); } finally { releasePhotoCapacity(spare); }
    await pause(0);
    expect(finished).toBe(false);
    release();
    expect(await running).toMatchObject({ exit: 1, report: { feasibility: "not-accepted", operationSettled: true,
      resultSettlement: "unsettled", comparison: { verdict: "inconclusive", fullRgbDecode: "not-confirmed" },
      requests: { postIntent: true, getIntent: true, postStatus: 201, boundedGetStatus: 200 } } });
  } finally { release(); await running; }
});

it("refuses source changes after the fixture read and does not reuse the consumed action", async () => {
  const read = fake.blob.getMockImplementation()!;
  const git = fake.git.getMockImplementation()!;
  fake.blob.mockImplementationOnce(async (...args) => {
    const object = await read(...args);
    fake.git.mockImplementation((executable: string, command: string[]) => command[0] === "status" ? " M scripts/synthetic.ts" : git(executable, command));
    return object;
  });
  expect((await run()).exit).toBe(1);
  const [first] = await parents();
  expect(first).toMatchObject({ postIntentAt: null, state: "not-sent" });
  fake.git.mockImplementation(git);
  expect((await run()).exit).toBe(1);
  expect(fake.blob).toHaveBeenCalledTimes(1);
  expect(await parents()).toEqual([first]);
  expect(await children()).toEqual([]);
  zeroWire();
});

it("does not turn missing durable accounting into free slots or acceptance", async () => {
  vi.spyOn(accounting, "readPrimaryFeasibilityAccounting").mockRejectedValueOnce(Error("Synthetic acknowledgement loss"));
  expect(await run()).toMatchObject({ exit: 1, report: { feasibility: "not-accepted", operationSettled: true,
    requests: { postIntent: null, postStatus: null, getIntent: null, boundedGetStatus: 200, accounting: "unknown" } } });
  expect((await parents())[0].postIntentAt).not.toBeNull();
  expect((await children())[0].requestIntentAt).not.toBeNull();
  expect(wire.posts).toHaveLength(1);
  expect(wire.image.requests).toHaveLength(1);
});

it.each(["seal", "head", "tree", "lockfile", "environment", "owner", "session", "seller", "grant", "source-version",
  "connection-version", "derivative", "recipe", "approval", "access reserve"])("rejects a wrong or stale %s pin without a send", async kind => {
  let selected = plan, session = cookie;
  const runOptions: Parameters<typeof run>[2] = {};
  if (kind === "seal") runOptions.seal = "0".repeat(64);
  if (kind === "environment") runOptions.env = { ...env, MARKETPLACE_TEST_BUILD: "1" };
  if (kind === "head" || kind === "tree" || kind === "lockfile") {
    selected = { ...plan, checkout: { ...plan.checkout, [kind]: "0".repeat(kind === "lockfile" ? 64 : 40) } };
  }
  if (kind === "owner") session = foreignCookie;
  if (kind === "session") selected = { ...plan, sessionHash: "0".repeat(64) };
  if (kind === "seller" || kind === "grant" || kind === "source-version" || kind === "connection-version") {
    const field = { seller: "sellerKey", grant: "grantHash", "source-version": "sourceVersion", "connection-version": "connectionVersion" }[kind];
    selected = { ...plan, binding: { ...plan.binding, [field]: kind === "connection-version" ? randomUUID() : "0".repeat(64) } };
  }
  if (kind === "derivative") selected = { ...plan, derivativeDigest: "0".repeat(64) };
  if (kind === "recipe") selected = { ...plan, comparisonRecipe: "different" };
  if (kind === "approval") runOptions.approval = "approve:" + "0".repeat(64);
  if (kind === "access reserve") await isolated.db.update(schema.ebayConnections)
    .set({ accessExpiresAt: sql`clock_timestamp()+interval '149 seconds'` }).where(eq(schema.ebayConnections.ownerId, plan.binding.ownerId));
  const result = await run(selected, session, runOptions);
  expect(result.exit).toBe(1);
  if (["seal", "head", "tree", "lockfile", "environment"].includes(kind)) expect(result.submittedCookie).toBe(false);
  expect(fake.blob).toHaveBeenCalledTimes(kind === "derivative" ? 1 : 0);
  expect((await parents()).every(row => row.postIntentAt === null)).toBe(true);
  expect(await children()).toEqual([]);
  zeroWire();
});

it.each(["missing", "extra", "hash", "timestamp"])("fails closed on a %s migration journal entry", async kind => {
  const pool = isolated.pool;
  const journal = "drizzle.__drizzle_migrations";
  const [latest] = (await pool.query("SELECT id,hash,created_at FROM " + journal + " ORDER BY created_at DESC LIMIT 1")).rows;
  if (kind === "missing") await pool.query("DELETE FROM " + journal + " WHERE id=$1", [latest.id]);
  if (kind === "extra") await pool.query("INSERT INTO " + journal + " (hash,created_at) VALUES ($1,$2)", ["extra-test-entry", "9999999999999"]);
  if (kind === "hash") await pool.query("UPDATE " + journal + " SET hash='synthetic-mismatch' WHERE id=$1", [latest.id]);
  if (kind === "timestamp") await pool.query("UPDATE " + journal + " SET created_at=created_at+1 WHERE id=$1", [latest.id]);
  try {
    expect(await run()).toMatchObject({ exit: 1, confirmed: false, report: { stopped: true, failure: "journal" } });
    expect(await parents()).toEqual([]);
    expect(fake.blob).not.toHaveBeenCalled();
    zeroWire();
  } finally {
    await pool.query("DELETE FROM " + journal + " WHERE hash='extra-test-entry'");
    await pool.query("INSERT INTO " + journal + " (id,hash,created_at) VALUES ($1,$2,$3) ON CONFLICT(id) DO UPDATE SET hash=excluded.hash,created_at=excluded.created_at",
      [latest.id, latest.hash, latest.created_at]);
  }
});

it.each(["pre-POST", "pre-GET", "post-comparison"])("refuses expiry across the final %s database lock", async stage => {
  const pool = isolated.pool;
  const { rows: [expiry] } = await pool.query("UPDATE sessions SET expires_at=clock_timestamp()+interval '3 seconds' WHERE id=$1 RETURNING expires_at", [sessionId]);
  const proto = DrizzleEbayImageVerificationRepository.prototype;
  const window = proto.window, check = proto.checkIntentContext;
  let checks = 0, waited = false, live = false, refusal: unknown;
  async function crossDeadline<T>(invoke: () => Promise<T>): Promise<T> {
    const blocker = await pool.connect();
    let pending: Promise<[PromiseSettledResult<T>]> | undefined;
    try {
      await blocker.query("BEGIN");
      await blocker.query("SELECT id FROM listings WHERE id=$1 FOR UPDATE", [plan.binding.listingId]);
      const { rows: [process] } = await blocker.query("SELECT clock_timestamp()<$1::timestamptz AS live, pg_backend_pid() AS pid", [expiry.expires_at]);
      live = process.live;
      if (!live) throw Error("Expired before the controlled lock.");
      pending = Promise.allSettled([invoke()]);
      for (let n = 0; n < 100 && !waited; n++) {
        waited = (await pool.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND $1::int=ANY(pg_blocking_pids(pid))) AS yes",
          [process.pid])).rows[0].yes;
        if (!waited) await pause(5);
      }
      if (waited) await pool.query("SELECT pg_sleep_until($1::timestamptz+interval '30 milliseconds')", [expiry.expires_at]);
    } finally {
      try { await blocker.query("ROLLBACK"); } finally { blocker.release(); await pending; }
    }
    const [result] = await pending;
    if (result.status === "fulfilled") return result.value;
    refusal = result.reason;
    throw refusal;
  }
  vi.spyOn(proto, "window").mockImplementation(function (this: typeof proto, ...args) {
    return stage === "pre-POST" && args[2] === "prepared"
      ? crossDeadline(() => window.apply(this, args)) : window.apply(this, args);
  });
  vi.spyOn(proto, "checkIntentContext").mockImplementation(function (this: typeof proto, ...args) {
    checks++;
    return stage === "pre-GET" && checks === 1 || stage === "post-comparison" && checks === 2
      ? crossDeadline(() => check.apply(this, args)) : check.apply(this, args);
  });
  const result = await run();
  // Deliberately outside the command/workflow catch. A swallowed assertion
  // cannot disguise a missing wait or a supposedly guarded SQL success.
  expect(live).toBe(true);
  expect(waited).toBe(true);
  expect(refusal).toBeInstanceOf(VerificationPersistenceError);
  expect(result).toMatchObject({ exit: 1, report: { feasibility: "not-accepted", operationSettled: true,
    requests: { postIntent: true, getIntent: stage !== "pre-POST" } } });
  expect((await parents())[0].postIntentAt).not.toBeNull();
  expect(wire.posts).toHaveLength(stage === "pre-POST" ? 0 : 1);
  expect(wire.image.requests).toHaveLength(stage === "post-comparison" ? 1 : 0);
}, 12_000);
