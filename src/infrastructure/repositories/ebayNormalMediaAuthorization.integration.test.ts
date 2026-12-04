import { mkdtempSync, mkdirSync, readFileSync, writeFileSync, copyFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { randomBytes, randomUUID } from "node:crypto";
import { eq, sql } from "drizzle-orm";
import { betterAuth } from "better-auth";
import { testUtils } from "better-auth/plugins";
import { authOptions } from "../../auth/options";
import { fakeUsableMediaDatabaseGuards } from "../../test/fakeUsableMediaDatabaseGuards";
import { disposableRealMediaDatabase } from "../../test/disposableRealMediaDatabase";
import { listingFixture } from "../../test/fixtures";
import { EBAY_DISCOVERY_SCOPES } from "../../application/ebayConnection";
import { mediaSessionHash, realMediaDigest, type RealMediaClaim, type RealMediaReviewGuard } from "../../application/ebayRealMedia";
import { generateVerificationFixture } from "../storage/verificationFixture";
import { PHOTO_RECIPE } from "../storage/photoDerivative/transformPhoto";
import { syntheticMediaEvidence, admittedMediaReceipt } from "../ebay/realMediaEvidence";
import { DrizzleListingRepository } from "./drizzleListingRepository";
import { DrizzleEbayRealMediaRepository } from "./drizzleEbayRealMediaRepository";
import * as schema from "../db/schema";

vi.mock("server-only", () => ({}));
vi.mock("dotenv", () => { throw Error("Private configuration forbidden."); });
vi.mock("../../test/testDatabase", () => ({ testDatabaseUrl: () => process.env.TEST_DATABASE_URL! }));
vi.mock("@vercel/blob", () => { throw Error("Provider SDK forbidden."); });
vi.mock("../ebay/ebayClient", () => { throw Error("Provider client forbidden."); });
vi.mock("../ebay/tokenCipher", () => { throw Error("Credential client forbidden."); });

let isolated: Awaited<ReturnType<typeof disposableRealMediaDatabase>>;
let guards: ReturnType<typeof fakeUsableMediaDatabaseGuards>;
let db: typeof isolated.db;
const a = schema.ebayRealMediaAttempts, receipts = schema.ebayRealMediaReceipts, associations = schema.ebayRealMediaAssociations;
const config = realMediaDigest("synthetic-ra6-config");
const makeAuth = (database: typeof db) => betterAuth({ ...authOptions(database, {
  BETTER_AUTH_URL: "https://127.0.0.1:3000", BETTER_AUTH_SECRET: randomBytes(32).toString("hex"), GITHUB_CLIENT_ID: "synthetic", GITHUB_CLIENT_SECRET: "synthetic",
}), session: { expiresIn: 604800, updateAge: 86400, deferSessionRefresh: true, cookieCache: { enabled: false } }, plugins: [testUtils()] });
let auth: ReturnType<typeof makeAuth>;
async function ownedFixture(seller?: string) {
  const h = (await auth.$context).test, owner = (await h.saveUser(h.createUser())).id;
  const login = await h.login({ userId: owner });
  const actor = await auth.api.getSession({ method: "GET", headers: login.headers, query: { disableRefresh: true, disableCookieCache: true }, returnHeaders: true });
  expect(actor.response?.user.id).toBe(owner); expect(actor.headers.has("set-cookie")).toBe(false);
  const session = actor.response!.session, listing = await new DrizzleListingRepository(db).create(owner, listingFixture());
  const image = randomUUID(), generated = await generateVerificationFixture();
  await db.insert(schema.listingImages).values({ id: image, listingId: listing.id, storageProvider: "vercel-blob", pathname: "synthetic-ra6/" + image,
    originalFilename: "generated.png", contentType: "image/png", byteSize: generated.bytes.length, order: 0, uploadedAt: new Date().toISOString() });
  await db.insert(schema.ebayConnections).values({ ownerId: owner, id: randomUUID(), version: randomUUID(), configHash: config, status: "connected", sellerId: seller ?? realMediaDigest(owner), sellerLabel: "Synthetic",
    scopes: [...EBAY_DISCOVERY_SCOPES], access: { ciphertext: "synthetic", iv: "synthetic", tag: "synthetic", keyVersion: 1 }, refresh: { ciphertext: "synthetic", iv: "synthetic", tag: "synthetic", keyVersion: 1 },
    connectedAt: sql`clock_timestamp()`, accessExpiresAt: sql`clock_timestamp()+interval '1 hour'`, refreshExpiresAt: sql`clock_timestamp()+interval '1 day'` });
  const repository = new DrizzleEbayRealMediaRepository(db);
  const content = { sourceDigest: generated.sourceDigest, derivativeDigest: realMediaDigest(generated.bytes), recipe: PHOTO_RECIPE, contentType: "image/png" as const, size: generated.bytes.length, width: 500, height: 600 };
  async function request(ttl = 30_000, actionHash = realMediaDigest(randomUUID())) {
    const binding = await repository.snapshot(owner, listing.id, image);
    const guard: RealMediaReviewGuard = { binding, sessionId: session.id, authorizationUntil: new Date(Date.now() + ttl).toISOString() };
    return { guard, input: { ownerId: owner, listingId: listing.id, imageId: image, listingVersion: binding.listingVersion, recipe: PHOTO_RECIPE, configHash: config, sessionHash: mediaSessionHash(owner, session.id), actionHash } };
  }
  async function claim(ttl = 30_000) { const review = await request(ttl); return { ...review, claim: await repository.claim(review.input, review.guard) }; }
  async function fence(ttl = 30_000) { const c = await claim(ttl); return { ...c, claim: await repository.fence(c.claim, content, c.guard) }; }
  const reply = { status: 201, location: "https://media-contract.invalid.test/image/test_resource_" + "a".repeat(16), body: {
    imageUrl: "https://eps-contract.invalid.test/photo/test_visual_" + "b".repeat(16) + ".png", expirationDate: new Date(Date.now() + 3_600_000).toISOString() } };
  const proof = (c: RealMediaClaim) => syntheticMediaEvidence(db, owner, c.id, reply);
  return { owner, session, listing, image, content, repository, request, claim, fence, proof, reply };
}
type Fixture = Awaited<ReturnType<typeof ownedFixture>>;
let f: Fixture;
const record = async (id: string) => (await db.select().from(a).where(eq(a.id, id)))[0];
async function deadline(fixture: Fixture, kind: "session" | "access" | "refresh", ms = 1000) {
  const date = String((await db.execute(sql`SELECT (clock_timestamp()+${ms}*interval '1 millisecond')::text AS value`)).rows[0].value);
  if (kind === "session") await db.update(schema.sessions).set({ expiresAt: new Date(date) }).where(eq(schema.sessions.id, fixture.session.id));
  else await db.update(schema.ebayConnections).set(kind === "access" ? { accessExpiresAt: date } : { refreshExpiresAt: date }).where(eq(schema.ebayConnections.ownerId, fixture.owner));
  const result = kind === "session"
    ? await db.execute(sql`SELECT expires_at::text AS value FROM sessions WHERE id=${fixture.session.id}`)
    : kind === "access" ? await db.execute(sql`SELECT access_expires_at::text AS value FROM ebay_connections WHERE owner_id=${fixture.owner}`)
      : await db.execute(sql`SELECT refresh_expires_at::text AS value FROM ebay_connections WHERE owner_id=${fixture.owner}`);
  return String(result.rows[0].value);
}
async function blocked<T>(lock: string, values: unknown[], until: string, operation: () => Promise<T>, expire = true) {
  const blocker = await isolated.pool.connect(); let pending: Promise<{ ok: true; value: T } | { ok: false; error: unknown }> | undefined;
  try {
    await blocker.query("BEGIN"); await blocker.query(lock, values);
    const pid = (await blocker.query("SELECT pg_backend_pid() AS id")).rows[0].id;
    pending = operation().then(value => ({ ok: true as const, value }), error => ({ ok: false as const, error }));
    let waiting = false;
    for (let n = 0; n < 100; n++) {
      waiting = (await isolated.pool.query("SELECT EXISTS(SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND wait_event_type='Lock' AND $1=ANY(pg_blocking_pids(pid))) AS yes", [pid])).rows[0].yes;
      if (waiting) break; await new Promise(resolve => setTimeout(resolve, 5));
    }
    expect(waiting).toBe(true);
    if (expire) await isolated.pool.query("SELECT pg_sleep_until($1::timestamptz+interval '20 milliseconds')", [until]);
    await blocker.query("ROLLBACK"); return await pending;
  } finally { await blocker.query("ROLLBACK"); blocker.release(); if (pending) await pending; }
}
beforeAll(async () => { guards = fakeUsableMediaDatabaseGuards(); isolated = await disposableRealMediaDatabase(); db = isolated.db; auth = makeAuth(db); }, 30_000);
beforeEach(async () => { f = await ownedFixture(); });
afterEach(() => guards.assertNoExternalAccess());
afterAll(async () => { if (isolated) await isolated.close(); guards?.restore(); });

it("requires signed current media authorization and retains one immutable effective ceiling", async () => {
  const c = await f.fence(), row = await record(c.claim.id);
  expect(Date.parse(row.authorizationUntil!)).toBeLessThanOrEqual(Date.parse(c.guard.authorizationUntil!));
  expect(Date.parse(row.authorizationUntil!)).toBeLessThanOrEqual(Date.parse(row.leaseUntil!));
  expect(await f.repository.acknowledge(c.claim, await f.proof(c.claim), { guard: c.guard, responseOnly: false })).toEqual({ state: "confirmed", associated: true });
  expect((await record(c.claim.id)).authorizationUntil).toBe(row.authorizationUntil);
  expect((await record(c.claim.id)).leaseUntil).toBeNull();
  expect(await f.repository.status(f.owner, c.claim.id)).toEqual({ state: "confirmed", associated: true });
});
it("omitted claim and fence guards cannot create a positive transition", async () => {
  const request = await f.request(); await expect(f.repository.claim(request.input)).rejects.toMatchObject({ code: "stale" });
  const c = await f.claim(); const before = await record(c.claim.id);
  await expect(f.repository.fence(c.claim, f.content)).rejects.toMatchObject({ code: "stale" });
  expect(await record(c.claim.id)).toEqual(before);
});
it.each(["omitted", "response-only"])("%s acknowledgement retains evidence but cannot associate or later reactivate", async kind => {
  const c = await f.fence(), proof = await f.proof(c.claim);
  const value = kind === "omitted" ? await f.repository.acknowledge(c.claim, proof) : await f.repository.acknowledge(c.claim, proof, { guard: c.guard, responseOnly: true });
  expect(value.associated).toBe(false); expect(await db.select().from(receipts).where(eq(receipts.attemptId, c.claim.id))).toHaveLength(1);
  expect((await f.repository.acknowledge(c.claim, proof, { guard: c.guard, responseOnly: false })).associated).toBe(false);
  expect(await db.select().from(associations).where(eq(associations.attemptId, c.claim.id))).toEqual([]);
});
it.each(["session", "access", "refresh"] as const)("fence rejects %s expiry AFTER its earlier context checks wait on the attempt", async kind => {
  const until = await deadline(f, kind), c = await f.claim(), before = await record(c.claim.id);
  const result = await blocked("SELECT id FROM ebay_real_media_attempts WHERE id=$1 FOR UPDATE", [c.claim.id], until, () => f.repository.fence(c.claim, f.content, c.guard));
  expect(result.ok).toBe(false); expect(await record(c.claim.id)).toEqual(before);
});
it("fence rejects the original confirmation ceiling after an attempt lock wait", async () => {
  const c = await f.claim(1000), before = await record(c.claim.id);
  const result = await blocked("SELECT id FROM ebay_real_media_attempts WHERE id=$1 FOR UPDATE", [c.claim.id], before.authorizationUntil!, () => f.repository.fence(c.claim, f.content, c.guard));
  expect(result.ok).toBe(false); expect(await record(c.claim.id)).toEqual(before);
});
it("a valid attempt lock wait still permits the exact original fence", async () => {
  const c = await f.claim(), result = await blocked("SELECT id FROM ebay_real_media_attempts WHERE id=$1 FOR UPDATE", [c.claim.id], c.guard.authorizationUntil!, () => f.repository.fence(c.claim, f.content, c.guard), false);
  expect(result.ok).toBe(true); expect((await record(c.claim.id)).postIntentAt).not.toBeNull();
});
it.each(["session", "access", "refresh"] as const)("positive acknowledgement cannot outlive %s while waiting on its association", async kind => {
  const until = await deadline(f, kind), c = await f.fence(), proof = await f.proof(c.claim);
  expect((await f.repository.acknowledge(c.claim, proof, { guard: c.guard, responseOnly: false })).associated).toBe(true);
  const result = await blocked("SELECT image_id FROM ebay_real_media_associations WHERE attempt_id=$1 FOR UPDATE", [c.claim.id], until,
    () => f.repository.acknowledge(c.claim, proof, { guard: c.guard, responseOnly: false }));
  expect(result.ok).toBe(true); if (result.ok) expect(result.value.associated).toBe(false);
  expect(await db.select().from(associations).where(eq(associations.attemptId, c.claim.id))).toEqual([]);
  expect(await db.select().from(receipts).where(eq(receipts.attemptId, c.claim.id))).toHaveLength(1);
});
it("cannot renew a deadline, delete an unfenced action, or rewrite its consumed bindings", async () => {
  const c = await f.claim(), before = await record(c.claim.id);
  await expect(db.delete(a).where(eq(a.id, c.claim.id))).rejects.toThrow();
  for (const field of ["action_hash", "session_hash", "claim_hash", "image_id", "recipe"]) {
    await expect(db.execute(sql.raw(`UPDATE ebay_real_media_attempts SET ${field}='tampered',revision=revision+1 WHERE id='${c.claim.id}'`))).rejects.toThrow();
  }
  await expect(db.update(a).set({ authorizationUntil: new Date(Date.now() + 90_000).toISOString(), revision: before.revision + 1 }).where(eq(a.id, c.claim.id))).rejects.toThrow();
  await expect(db.execute(sql`TRUNCATE ebay_real_media_attempts CASCADE`)).rejects.toThrow();
  expect(await record(c.claim.id)).toEqual(before);
});
it("SQL owns intent/update dates and ignores a backdated repository clock", async () => {
  const c = await f.claim(), past = new DrizzleEbayRealMediaRepository(db, () => new Date("2000-01-01T00:00:00Z"));
  const fenced = await past.fence(c.claim, f.content, c.guard), row = await record(c.claim.id);
  expect(Date.parse(row.postIntentAt!)).toBeGreaterThan(Date.now() - 5_000);
  await f.repository.acknowledge(fenced, await f.proof(fenced), { guard: c.guard, responseOnly: false });
  await expect(db.update(a).set({ updatedAt: "2999-01-01T00:00:00Z", revision: row.revision + 2, authorizationUntil: "2999-01-01T00:00:00Z" }).where(eq(a.id, c.claim.id))).rejects.toThrow();
});

it.each(["session", "access", "refresh"] as const)("claim resamples %s after waiting on an expired previous attempt", async kind => {
  const old = await f.claim(100); await isolated.pool.query("SELECT pg_sleep_until(authorization_until+interval '20 milliseconds') FROM ebay_real_media_attempts WHERE id=$1", [old.claim.id]);
  const until = await deadline(f, kind), review = await f.request(), before = await record(old.claim.id);
  const result = await blocked("SELECT id FROM ebay_real_media_attempts WHERE id=$1 FOR UPDATE", [old.claim.id], until, () => f.repository.claim(review.input, review.guard));
  expect(result.ok).toBe(false); expect(await record(old.claim.id)).toEqual(before);
  expect(await db.select().from(a).where(eq(a.ownerId, f.owner))).toHaveLength(1);
});
it.each(["session", "access", "refresh"] as const)("final send check rejects %s after its attempt wait", async kind => {
  const until = await deadline(f, kind), c = await f.fence(), before = await record(c.claim.id);
  const result = await blocked("SELECT id FROM ebay_real_media_attempts WHERE id=$1 FOR UPDATE", [c.claim.id], until, () => f.repository.beforeSend(c.claim, c.guard));
  expect(result.ok).toBe(false); expect(await record(c.claim.id)).toEqual(before);
});
it.each(["expired", "future"])("direct SQL cannot substitute a %s timestamp for current authorization", async kind => {
  const c = await f.claim(kind === "expired" ? 100 : 30_000), before = await record(c.claim.id);
  if (kind === "expired") await isolated.pool.query("SELECT pg_sleep_until($1::timestamptz+interval '20 milliseconds')", [before.authorizationUntil]);
  const query = db.update(a).set({ sourceDigest: f.content.sourceDigest, derivativeDigest: f.content.derivativeDigest, contentType: f.content.contentType,
    encodedSize: f.content.size, width: 500, height: 600, state: "unknown", postIntentAt: kind === "expired" ? before.createdAt : "2999-01-01T00:00:00Z", revision: before.revision + 1 }).where(eq(a.id, c.claim.id));
  if (kind === "expired") { await expect(query).rejects.toThrow(); expect(await record(c.claim.id)).toEqual(before); }
  else { await query; expect(Date.parse((await record(c.claim.id)).postIntentAt!)).toBeLessThan(Date.now()+1000); }
});
it("direct SQL fails closed instead of taking a reverse-order context wait", async () => {
  const c = await f.claim(), before = await record(c.claim.id), blocker = await isolated.pool.connect();
  try {
    await blocker.query("BEGIN"); await blocker.query("SELECT id FROM listings WHERE id=$1 FOR UPDATE", [f.listing.id]);
    await expect(db.update(a).set({ sourceDigest: f.content.sourceDigest, derivativeDigest: f.content.derivativeDigest, contentType: "image/png", encodedSize: f.content.size,
      width: 500, height: 600, state: "unknown", postIntentAt: new Date().toISOString(), revision: 1 }).where(eq(a.id, c.claim.id))).rejects.toThrow();
  } finally { await blocker.query("ROLLBACK"); blocker.release(); }
  expect(await record(c.claim.id)).toEqual(before);
});
it.each([true, false])("statement-final claim guard covers an immediate owner FK wait (expires=%s)", async expires => {
  const c = await f.claim(), template = await record(c.claim.id); await f.repository.notSent(c.claim);
  const id = randomUUID(), until = new Date(Date.now()+(expires?1000:30_000)).toISOString();
  const values = { ...template, id, actionHash: realMediaDigest(randomUUID()), claimHash: realMediaDigest(randomUUID()), state: "preparing", revision: 0,
    reason: null, authorizationUntil: until, leaseUntil: until };
  const result = await blocked("SELECT id FROM users WHERE id=$1 FOR UPDATE", [f.owner], until, () => db.insert(a).values(values), expires);
  expect(result.ok).toBe(!expires);
  expect(await db.select().from(a).where(eq(a.id,id))).toHaveLength(expires?0:1);
  expect((await record(c.claim.id)).state).toBe("not-sent");
});
it("null, infinite and already expired ceilings cannot create a normal claim", async () => {
  const c = await f.claim(), template = await record(c.claim.id); await f.repository.notSent(c.claim);
  for (const until of [null, "infinity", new Date(Date.now()-1).toISOString()]) {
    await expect(db.insert(a).values({ ...template, id: randomUUID(), actionHash: realMediaDigest(randomUUID()), revision: 0, state: "preparing", authorizationUntil: until })).rejects.toThrow();
  }
});
it("late evidence remains idempotent after expiry without reactivating its association", async () => {
  const c = await f.fence(150), proof = await f.proof(c.claim);
  await isolated.pool.query("SELECT pg_sleep_until(authorization_until+interval '20 milliseconds') FROM ebay_real_media_attempts WHERE id=$1",[c.claim.id]);
  for (let n=0;n<2;n++) expect(await f.repository.acknowledge(c.claim,proof,{guard:c.guard,responseOnly:false})).toEqual({state:"residual",associated:false});
  expect(await db.select().from(receipts).where(eq(receipts.attemptId,c.claim.id))).toHaveLength(1);
  expect((await record(c.claim.id)).postIntentAt).not.toBeNull();
});
it.each(["session", "access", "refresh"] as const)("current status detaches an association after %s expires", async kind => {
  const until=await deadline(f,kind,300),c=await f.fence();
  expect((await f.repository.acknowledge(c.claim,await f.proof(c.claim),{guard:c.guard,responseOnly:false})).associated).toBe(true);
  await isolated.pool.query("SELECT pg_sleep_until($1::timestamptz+interval '20 milliseconds')",[until]);
  expect(await f.repository.status(f.owner,c.claim.id)).toEqual({state:"residual",associated:false});
  expect(await db.select().from(receipts).where(eq(receipts.attemptId,c.claim.id))).toHaveLength(1);
});

it("upgrades populated pre-0015 history without inventing authorization, and repeats safely", async () => {
  const folder=mkdtempSync(join(tmpdir(),"ra6-pre-0015-"));let old:Awaited<ReturnType<typeof disposableRealMediaDatabase>>|undefined;
  try {
    mkdirSync(join(folder,"meta"));
    const journal=JSON.parse(readFileSync("drizzle/meta/_journal.json","utf8"));journal.entries=journal.entries.filter((e:{idx:number})=>e.idx<15);
    writeFileSync(join(folder,"meta/_journal.json"),JSON.stringify(journal));
    for(const entry of journal.entries)copyFileSync(join("drizzle",entry.tag+".sql"),join(folder,entry.tag+".sql"));
    old=await disposableRealMediaDatabase(folder);
    await old.db.insert(schema.users).values((await db.select().from(schema.users).where(eq(schema.users.id,f.owner))));
    await old.db.insert(schema.sessions).values((await db.select().from(schema.sessions).where(eq(schema.sessions.id,f.session.id))));
    await old.db.insert(schema.listings).values((await db.select().from(schema.listings).where(eq(schema.listings.id,f.listing.id))));
    await old.db.insert(schema.listingImages).values((await db.select().from(schema.listingImages).where(eq(schema.listingImages.id,f.image))));
    await old.db.insert(schema.ebayConnections).values((await db.select().from(schema.ebayConnections).where(eq(schema.ebayConnections.ownerId,f.owner))));
    const c=await f.claim(), template=(await isolated.pool.query("SELECT * FROM ebay_real_media_attempts WHERE id=$1",[c.claim.id])).rows[0];
    const ids:string[]=[];
    for(const state of ["preparing","not-sent","unknown","residual","confirmed"]){
      const row={...template,id:randomUUID(),action_hash:realMediaDigest(randomUUID()),claim_hash:realMediaDigest(randomUUID()),state:state==="preparing"?"preparing":state==="not-sent"?"not-sent":"unknown"};
      if(["unknown","residual","confirmed"].includes(state))Object.assign(row,{post_intent_at:new Date(),source_digest:realMediaDigest("source:"+state),derivative_digest:realMediaDigest("derivative:"+state),content_type:"image/png",encoded_size:17,width:500,height:600});
      await old.pool.query("INSERT INTO ebay_real_media_attempts SELECT (jsonb_populate_record(NULL::ebay_real_media_attempts,$1::jsonb)).*",[JSON.stringify(row)]);ids.push(row.id);
      if(state==="residual"||state==="confirmed"){
        const proof=await syntheticMediaEvidence(old.db,f.owner,row.id,f.reply),name=(await old.pool.query("SELECT current_database() AS name")).rows[0].name;
        const evidence=admittedMediaReceipt(proof,name,f.owner,row.id),id=randomUUID();
        await old.db.insert(receipts).values({id,attemptId:row.id,...evidence,createdAt:new Date().toISOString()});
        await old.pool.query("UPDATE ebay_real_media_attempts SET state=$2,revision=revision+1,updated_at=clock_timestamp() WHERE id=$1",[row.id,state]);
        if(state==="confirmed")await old.db.insert(associations).values({imageId:f.image,ownerId:f.owner,listingId:f.listing.id,connectionId:row.connection_id,attemptId:row.id,receiptId:id,createdAt:new Date().toISOString()});
      }
    }
    // A capture-only retired row has no positive normal ceiling to reconstruct.
    const capture={...template,id:randomUUID(),operation:"capture-only",state:"not-sent",action_hash:realMediaDigest(randomUUID()),claim_hash:realMediaDigest(randomUUID())};
    // Capture INSERT requires a preparing claim, then its unchanged retirement guard.
    capture.state="preparing";capture.image_id=randomUUID();
    const image=(await db.select().from(schema.listingImages).where(eq(schema.listingImages.id,f.image)))[0];
    await old.db.insert(schema.listingImages).values({...image,id:capture.image_id,pathname:"synthetic-ra6/"+capture.image_id,order:1});
    capture.source_version=(await old.pool.query("SELECT real_media_source_version($1) AS value",[capture.image_id])).rows[0].value;capture.image_order=1;
    await old.pool.query("INSERT INTO ebay_real_media_attempts SELECT (jsonb_populate_record(NULL::ebay_real_media_attempts,$1::jsonb)).*",[JSON.stringify(capture)]);
    await old.pool.query("UPDATE ebay_real_media_attempts SET state='not-sent',lease_until=NULL,revision=1,updated_at=clock_timestamp() WHERE id=$1",[capture.id]);
    const before=(await old.pool.query("SELECT * FROM ebay_real_media_attempts ORDER BY id")).rows;
    const beforeReceipts=await old.db.select().from(receipts),beforeAssociations=await old.db.select().from(associations);
    await migrate(old.db,{migrationsFolder:"drizzle"});await migrate(old.db,{migrationsFolder:"drizzle"});
    const after=(await old.pool.query("SELECT * FROM ebay_real_media_attempts ORDER BY id")).rows;
    expect(after.map(({authorization_until:until,...row})=>{expect(until).toBeNull();return row;})).toEqual(before);
    expect(await old.db.select().from(receipts)).toEqual(beforeReceipts);expect(await old.db.select().from(associations)).toEqual(beforeAssociations);
    for(const id of ids)expect((await old.pool.query("SELECT normal_media_authorize(id,owner_id,claim_hash,revision,'claim') AS value FROM ebay_real_media_attempts WHERE id=$1",[id])).rows[0].value).toBeNull();
    await expect(old.pool.query("UPDATE ebay_real_media_attempts SET authorization_until=clock_timestamp()+interval '30 seconds',revision=revision+1 WHERE id=$1",[ids[0]])).rejects.toThrow();
    const legacy=new DrizzleEbayRealMediaRepository(old.db);
    expect(await legacy.status(f.owner,ids[4])).toEqual({state:"residual",associated:false});
    expect(await old.db.select().from(receipts)).toEqual(beforeReceipts);
    await expect(old.db.delete(a).where(eq(a.id,ids[1]))).rejects.toThrow();
    expect((await old.pool.query("SELECT count(*)::int AS n FROM drizzle.__drizzle_migrations")).rows[0].n).toBe(16);
  }finally{await old?.close();rmSync(folder,{recursive:true,force:true});}
},30_000);

it.each([true,false])("an actual source-index wait preserves the global fence (expires=%s)",async expires=>{
  const first=await f.fence(),row=await record(first.claim.id);
  await db.update(schema.ebayConnections).set({status:"disconnected",sellerId:null,version:randomUUID()}).where(eq(schema.ebayConnections.ownerId,f.owner));
  const other=await ownedFixture(row.sellerKey), c=await other.claim(expires?1000:30_000), before=await record(c.claim.id);
  const result=await blocked("UPDATE ebay_real_media_attempts SET reason='changed',revision=revision+1 WHERE id=$1",[first.claim.id],before.authorizationUntil!,()=>other.repository.fence(c.claim,{...other.content,sourceDigest:row.sourceDigest!},c.guard),expires);
  // The existing immutable source is never reclaimed, whether the waiter is still authorized or not.
  expect(result.ok).toBe(false);expect(await record(c.claim.id)).toEqual(before);
  expect((await record(first.claim.id)).sourceDigest).toBe(row.sourceDigest);
});
it("direct late receipt evidence detaches a revoked association without rewriting its history",async()=>{
  const c=await f.fence();await f.repository.acknowledge(c.claim,await f.proof(c.claim),{guard:c.guard,responseOnly:false});
  const before=await record(c.claim.id), [receipt]=await db.select().from(receipts).where(eq(receipts.attemptId,c.claim.id));
  await db.delete(schema.sessions).where(eq(schema.sessions.id,f.session.id));
  await db.insert(receipts).values({...receipt,id:randomUUID(),fingerprint:realMediaDigest(randomUUID()),level:"partial",maximumUrl:null});
  expect(await record(c.claim.id)).toEqual(before);
  expect(await db.select().from(receipts).where(eq(receipts.attemptId,c.claim.id))).toHaveLength(2);
  expect(await db.select().from(associations).where(eq(associations.attemptId,c.claim.id))).toEqual([]);
  await expect(db.insert(associations).values({imageId:f.image,ownerId:f.owner,listingId:f.listing.id,connectionId:before.connectionId,attemptId:c.claim.id,receiptId:receipt.id,createdAt:new Date().toISOString()})).rejects.toThrow();
});

it.each([true,false])("statement-final association guard covers an owner FK wait (expires=%s)",async expires=>{
  const c=await f.fence(expires?1000:30_000);
  await f.repository.acknowledge(c.claim,await f.proof(c.claim),{guard:c.guard,responseOnly:false});
  const [association]=await db.select().from(associations).where(eq(associations.attemptId,c.claim.id));
  await db.delete(associations).where(eq(associations.attemptId,c.claim.id));
  const before=await record(c.claim.id);
  const result=await blocked("SELECT id FROM users WHERE id=$1 FOR UPDATE",[f.owner],before.authorizationUntil!,()=>db.insert(associations).values(association),expires);
  expect(result.ok).toBe(!expires);expect(await record(c.claim.id)).toEqual(before);
  expect(await db.select().from(associations).where(eq(associations.attemptId,c.claim.id))).toHaveLength(expires?0:1);
  expect(await db.select().from(receipts).where(eq(receipts.attemptId,c.claim.id))).toHaveLength(1);
});
it.each(["confirmation","session","access","refresh"] as const)("SQL bounds a new ceiling by the original %s authorization",async kind=>{
  const bound=kind==="confirmation"?undefined:await deadline(f,kind,10_000);
  const request=await f.request(60_000), c=await f.repository.claim(request.input,request.guard),row=await record(c.id);
  expect(Date.parse(row.authorizationUntil!)).toBeLessThanOrEqual(Date.parse(row.createdAt)+30_000);
  if(bound)expect(Date.parse(row.authorizationUntil!)).toBeLessThanOrEqual(Date.parse(bound));
  expect(Date.parse(row.authorizationUntil!)).toBeLessThanOrEqual(Date.parse(row.leaseUntil!));
});
