import { randomBytes, randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import { testUtils } from "better-auth/plugins";
import { authOptions } from "../auth/options";
import * as schema from "../infrastructure/db/schema";
import { inventoryDigest } from "../application/ebayInventoryPersistence";
import { ebayConfig } from "../infrastructure/ebay/config";
import { disposableInventoryDatabase } from "./disposableInventoryDatabase";
import { openLocalSessionReader, LOCAL_ORIGIN } from "../../scripts/local-session";
import { install } from "../../scripts/offer-probe/journal";
import { browser } from "../../scripts/offer-probe/browser";
import { destination, verifyActivation } from "../../scripts/offer-probe/launch";
import { draft, scopes, type Call, type Reply } from "../../scripts/offer-probe/contract";
import { offerProbe } from "../../scripts/offer-probe/workflow";
import type { Send } from "../../scripts/offer-probe/transport";

const forbidden = vi.hoisted(() => vi.fn(() => { throw Error("External request forbidden."); }));
vi.mock("node:https", async importOriginal => ({ ...await importOriginal<typeof import("node:https")>(), request: forbidden }));
vi.mock("@vercel/blob", () => forbidden());
const pin = inventoryDigest("TESTUSER_offline");
const stablePin = inventoryDigest("ebay-sandbox-eias-v1\0synthetic-stable-identity");
const identity = '<GetUserResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack><User><UserID>TESTUSER_offline</UserID><EIASToken>synthetic-stable-identity</EIASToken></User></GetUserResponse>';
const json = (value: unknown, status = 200): Reply => ({ status, mime: "application/json", bytes: Buffer.from(JSON.stringify(value)) });
const grant = { access_token: "example-opaque", token_type: "Bearer", expires_in: 3600, scope: scopes.join(" ") };

let database: Awaited<ReturnType<typeof disposableInventoryDatabase>>;
let reader: ReturnType<typeof openLocalSessionReader> | undefined;
let databaseName: string;
beforeEach(async () => {
  vi.stubGlobal("fetch", forbidden);
  database = await disposableInventoryDatabase();
  databaseName = (await database.pool.query("SELECT current_database() AS name")).rows[0].name;
  await install(database.db, databaseName);
}, 30000);
afterEach(async () => {
  await reader?.close();
  reader = undefined;
  await database.close();
  vi.unstubAllGlobals();
  expect(forbidden).not.toHaveBeenCalled();
}, 30000);

async function fixture() {
  const env = { NODE_ENV: "development" as const, DATABASE_URL: database.pool.options.connectionString!,
    BETTER_AUTH_URL: LOCAL_ORIGIN, BETTER_AUTH_SECRET: randomBytes(32).toString("hex"),
    GITHUB_CLIENT_ID: "fake", GITHUB_CLIENT_SECRET: "synthetic", EBAY_ENVIRONMENT: "sandbox",
    EBAY_SANDBOX_CLIENT_ID: "example", EBAY_SANDBOX_CLIENT_SECRET: "synthetic", EBAY_SANDBOX_RUNAME: "synthetic-only" };
  const auth = betterAuth({ ...authOptions(database.db, env), plugins: [testUtils()] });
  const test = (await auth.$context).test;
  const user = await test.saveUser(test.createUser());
  await database.db.insert(schema.accounts).values({ userId: user.id, id: randomUUID(), providerId: "github", accountId: "991" });
  const login = await test.login({ userId: user.id });
  reader = openLocalSessionReader(env, true);
  const actor = (await reader.sessionFromHeaders(login.headers))!;
  expect(actor.ownerId).toBe(user.id);
  const listing = randomUUID(), plan = draft(listing, new Date().toISOString());
  const settings = { database: databaseName, listing, plan, githubPin: inventoryDigest("991"), sellerPin: pin, stablePin,
    seal: inventoryDigest("test"), expires: Date.now()+900000, config: ebayConfig(env) };
  const replies = [json(grant), { status: 200, mime: "text/xml", bytes: Buffer.from(identity) },
    json({ sellerRegistrationCompleted: true }), json({ programs: [{ programType: "SELLING_POLICY_MANAGEMENT" }] }),
    json({ total: 0 }), { status: 204, mime: "", bytes: Buffer.alloc(0) },
    json({ sku: plan.item.sku, ...plan.item.fields }), json({ offerId: "883" }, 201),
    json({ ...plan.offer, offerId: "883", status: "UNPUBLISHED" })];
  const requests: Call[] = [];
  const controller = new AbortController();
  const { signal } = controller;
  const hooks = new Map<number, () => Promise<void>>();
  const send: Send = async (call, _, observation) => {
    requests.push(call);
    const n = requests.length;
    const rows = (await database.pool.query("SELECT slot FROM offer_probe.intent ORDER BY slot")).rows;
    expect(rows.length).toBe(n);
    observation.dispatch = "sent";
    const reply = replies[n-1];
    observation.status = reply.status;
    try { await hooks.get(n)?.(); } finally { observation.settled = true; }
    return reply;
  };
  const build = () => offerProbe(database.db, settings, send, () => {});
  const probe = build();
  const start = async () => new URL((await probe.start(actor, signal))!).searchParams.get("state")!;
  async function run() {
    await probe.callback(actor, await start(), "fake-code", signal);
    await probe.confirm(actor, signal);
  }
  return { actor, settings, requests, controller, signal, replies, hooks, build, probe, start, run, auth, login };
}

it("drives the signed browser flow, returns bounded facts, preserves one attempt and uses no regular account connection", async () => {
  const f = await fixture();
  const handler = browser(f.probe, reader!.sessionFromHeaders, async req => {
    if (new URL(req.url).pathname === "/api/auth/callback/github") return new Response(null, { status: 302 });
    return f.auth.handler(req);
  });
  const home = "/operator/offer";
  function route(path: string, signed: boolean, body?: string) {
    const headers = new Headers({ host: "127.0.0.1:3000", origin: LOCAL_ORIGIN, "sec-fetch-site":"same-origin",
      "content-type":"application/x-www-form-urlencoded" });
    if (signed) headers.set("cookie", f.login.headers.get("cookie")!);
    return handler(new Request(LOCAL_ORIGIN + path, { headers, method: body ? "POST" : "GET", body }));
  }
  const form = "confirmation=" + (await (await route(home,false)).text()).match(/value="([0-9a-f]{64})"/)![1];
  expect((await route(home+"/login",false,form)).headers.get("location")).toMatch(/^https:\/\/github\.com\/login\/oauth\/authorize/);
  await route("/api/auth/callback/github?code=synthetic",false);
  expect((await route(home+"/authorize",true,form+"&url=ignored")).status).toBe(409);
  const consent = new URL((await route(home+"/authorize",true,form)).headers.get("location")!);
  expect(consent.origin).toBe("https://auth.sandbox.ebay.com");
  expect(consent.searchParams.get("scope")).toBe(scopes.join(" "));
  const callback = "/api/integrations/ebay/callback?code=fake-code&state="+consent.searchParams.get("state");
  expect((await route(callback,true)).headers.get("location")).toBe(home);
  expect(f.requests).toHaveLength(4);
  expect((await route(callback,true)).status).toBe(409);
  await Promise.all([route(home+"/confirm",true,form),route(home+"/confirm",true,form)]);
  expect(f.probe.report().phase).toBe("observed");
  expect(f.requests).toHaveLength(9);
  const html = await (await route(home,true)).text();
  expect(html).toMatch(/Unpublished offer observed/);
  const history = await database.pool.query("SELECT * FROM offer_probe.outcome ORDER BY slot");
  expect(history.rows).toHaveLength(9);
  expect(history.rows.every(row=>row.accepted && row.settled)).toBe(true);
  expect(history.rows[7].reference).toBe("883");
  expect(html + JSON.stringify(history.rows)).not.toMatch(/example-opaque|TESTUSER_offline|fake-code|synthetic-stable-identity/);
  expect((await database.pool.query("SELECT 1 FROM ebay_connections")).rowCount).toBe(0);
  expect((await route(home+"/logout",true,form)).status).toBe(303);
  expect(await reader!.sessionFromHeaders(f.login.headers)).toBeNull();
  expect(f.probe.report().phase).toBe("observed");
  await expect(database.pool.query("DELETE FROM offer_probe.intent")).rejects.toThrow("Immutable");
  await expect(database.pool.query("UPDATE offer_probe.draft SET binding='other'")).rejects.toThrow("Immutable");
  await expect(f.build().start(f.actor,f.signal)).resolves.toBeNull();
  await expect(install(database.db,databaseName)).rejects.toThrow();
});

it("accepts only the display prefix difference for the same preverified seller", async () => {
  const f = await fixture();
  f.replies[1].bytes = Buffer.from(identity.replace("TESTUSER_", "testuser_"));
  await f.probe.callback(f.actor, await f.start(), "fake-code", f.signal);
  expect(f.probe.report().phase).toBe("armed");
  expect(f.requests).toHaveLength(4);
  expect((await database.pool.query("SELECT seller FROM offer_probe.outcome WHERE slot=2")).rows).toEqual([{ seller: stablePin }]);
  expect(JSON.stringify(f.probe.report())).not.toMatch(/testuser_|synthetic-stable-identity/i);
  f.probe.halt();
});

it.each<[number, Reply]>([
  [2,{status:200,mime:"text/xml",bytes:Buffer.from(identity.replace("synthetic-stable-identity","different-stable-identity"))}],
  [2,{status:200,mime:"text/xml",bytes:Buffer.from(identity.replace("TESTUSER_offline","testuser_Offline"))}],
  [1,json({...grant,scope:"incorrect"})],
  [2,{status:200,mime:"text/xml",bytes:Buffer.from(identity.replace("offline","wrong"))}],
  [2,{status:200,mime:"text/xml",bytes:Buffer.from(identity.replace("Success","Warning"))}],
  [3,json({sellerRegistrationCompleted:false})],
  [4,json({programs:[]})],
  [5,json({total:1})], [5,json({total:0},404)],
  [6,json({warnings:[{}]})], [7,json({sku:"replacement"})],
  [8,json({offerId:"wrong/path"},201)], [9,json({offerId:"883",status:"PUBLISHED"})],
])("halts permanently on unacceptable slot %i", async (slot, bad) => {
  const f = await fixture();
  f.replies[slot-1] = bad;
  await f.run();
  await f.probe.confirm(f.actor,f.signal);
  expect(f.requests).toHaveLength(slot);
  expect(f.probe.report()).toMatchObject({ phase:"stopped",associated:false,retryAllowed:false });
  expect(f.probe.report().entries.slice(-1)[0]).toMatchObject({ committed:true, accepted:false, recorded:true });
});

it.each([
  { auction: 0, fixedPrice: 1, accepted: true },
  { auction: 1, fixedPrice: 0, accepted: false },
])("requires consistent shipping before the simulated offer (auction $auction)", async ({ auction, fixedPrice, accepted }) => {
  const f = await fixture();
  const { sku, fields } = f.settings.plan.item;
  f.replies[6] = json({ sku, product: fields.product, availability: {
    shipToLocationAvailability: { quantity: 1, allocationByFormat: { auction, fixedPrice }, availabilityDistributions: [] },
  } });
  await f.run();
  await f.probe.confirm(f.actor, f.signal);
  const report = f.probe.report();
  expect(report).toMatchObject({ phase: accepted ? "observed" : "stopped", retryAllowed: false, associated: false });
  expect(report.entries[6]).toMatchObject({ committed: true, settled: true, accepted, recorded: true });
  expect(f.requests).toHaveLength(accepted ? 9 : 7);
  expect(f.requests.filter(call => call.path === "/sell/inventory/v1/offer")).toHaveLength(accepted ? 1 : 0);
  expect(JSON.stringify(report)).not.toMatch(/allocationByFormat|availabilityDistributions/);
  await expect(f.build().start(f.actor, f.signal)).resolves.toBeNull();
});

it.each([6,8,9])("keeps uncertain slot %i consumed on a lost response", async n => {
  const f = await fixture();
  f.hooks.set(n, async () => { throw Error("synthetic loss"); });
  await f.run();
  expect(f.requests).toHaveLength(n);
  expect(f.probe.report().entries.slice(-1)[0]).toMatchObject({ committed:true, accepted:false, dispatch:"sent", settled:true });
  expect(await f.build().start(f.actor,f.signal)).toBeNull();
});

it("retains the observed 201 if cancelled but makes no final read", async () => {
  const f = await fixture();
  f.hooks.set(8,async () => f.controller.abort());
  await f.run();
  expect(f.probe.report().entries.slice(-1)[0]).toMatchObject({ status:201, accepted:false, recorded:true, settled:true });
  expect(f.requests).toHaveLength(8);
  expect((await database.pool.query("SELECT reference FROM offer_probe.outcome WHERE slot=8")).rows[0].reference).toBe("883");
});

it("refuses a different signed-in owner before consent", async () => {
  const f = await fixture();
  f.settings.githubPin = inventoryDigest("different");
  expect(await f.build().start(f.actor,f.signal)).toBeNull();
  expect(f.requests).toHaveLength(0);
});
it.each(["state","session"])("refuses a substituted callback %s", async part => {
  const f = await fixture();
  const state = await f.start();
  await f.probe.callback(part === "state" ? f.actor : { ...f.actor, id: randomUUID() },
    part === "state" ? "wrong" : state,"fake-code",f.signal);
  expect(f.requests).toHaveLength(0);
  expect(f.probe.report().phase).toBe("stopped");
});

it("requires sufficient remaining grant before resource writes", async () => {
  const f = await fixture();
  f.replies[0] = json({...grant,expires_in:149});
  await f.run();
  expect(f.requests).toHaveLength(5);
  expect(f.probe.report().phase).toBe("stopped");
});
it("retains an unacknowledged intent when saving the offer ID fails", async () => {
  const f = await fixture();
  await database.pool.query("ALTER TABLE offer_probe.outcome ADD CHECK(slot<>8)");
  await f.run();
  expect(f.requests).toHaveLength(8);
  expect(f.probe.report().entries.slice(-1)[0]).toMatchObject({status:201,committed:true,recorded:false,accepted:false});
  expect(await f.build().start(f.actor,f.signal)).toBeNull();
});

it("enforces reviewed checkout and loopback settings before activation", () => {
  const now=Date.now(), pins={ mode:"one-disposable-offer-v1",head:"a".repeat(40),tree:"b".repeat(40),
    lockfile:"c".repeat(64),githubPin:"d".repeat(64),sellerPin:pin,stablePin,configuration:"e".repeat(64),
    database:"mpa_offer_"+"f".repeat(24),listing:randomUUID(),version:new Date(now).toISOString(),
    expires:now+600000,exclusiveSeller:true,residualsAccepted:true,ceiling:9 };
  const text=JSON.stringify(pins), bytes=Buffer.from(text);
  expect(verifyActivation(bytes,inventoryDigest(text),now)).toEqual(pins);
  expect(()=>verifyActivation(bytes,"0".repeat(64),now)).toThrow();
  expect(()=>verifyActivation(bytes,inventoryDigest(text),pins.expires)).toThrow();
  for (const stablePin of [undefined, "", "malformed", pins.sellerPin, pins.githubPin]) {
    const invalid = JSON.stringify({ ...pins, stablePin });
    expect(() => verifyActivation(Buffer.from(invalid), inventoryDigest(invalid), now)).toThrow();
  }
  const base="postgresql://fixture:synthetic@127.0.0.1:60001/"+pins.database;
  function check(value:string) { destination({NODE_ENV:"development",BETTER_AUTH_URL:LOCAL_ORIGIN,DATABASE_URL:value},pins.database); }
  expect(()=>check(base)).not.toThrow();
  for (const invalid of [base+"?host=other",base+"?options=x",base.replace("127.0.0.1","localhost"),base.replace(pins.database,"development")]) {
    expect(()=>check(invalid)).toThrow();
  }
});

it("refuses the resource sequence if the sealed deadline passes while waiting on the draft lock", async () => {
  const f = await fixture();
  f.settings.expires = Date.now()+1100;
  const probe = f.build();
  const target = await probe.start(f.actor, f.signal);
  const state = new URL(target!).searchParams.get("state");
  await probe.callback(f.actor,state,"fake-code",f.signal);
  expect(probe.report().phase).toBe("armed");
  const client = await database.pool.connect();
  let pending: Promise<void> | undefined;
  try {
    await client.query("BEGIN");
    const blocker = (await client.query("SELECT pg_backend_pid() AS pid FROM offer_probe.draft FOR UPDATE")).rows[0].pid;
    pending = probe.confirm(f.actor,f.signal);
    await vi.waitFor(async () => {
      const result = await database.pool.query("SELECT 1 FROM pg_stat_activity WHERE $1=ANY(pg_blocking_pids(pid))", [blocker]);
      expect(result.rowCount).toBeGreaterThan(0);
    });
    expect(Date.now()).toBeLessThan(f.settings.expires);
    await client.query("SELECT pg_sleep_until(to_timestamp($1::double precision / 1000))",[f.settings.expires]);
  } finally {
    await client.query("ROLLBACK");
    client.release();
    await pending;
  }
  expect(f.requests).toHaveLength(4);
  expect(probe.report().phase).toBe("stopped");
  expect((await database.pool.query("SELECT slot FROM offer_probe.intent")).rowCount).toBe(4);
});

it.each([5,7])("blocks a write on session revocation at slot %i", async n => {
  const f = await fixture();
  f.hooks.set(n,async () => { await database.pool.query("DELETE FROM sessions WHERE id=$1",[f.actor.id]); });
  await f.run();
  expect(f.requests).toHaveLength(n);
  expect(f.probe.report().phase).toBe("stopped");
  expect(f.probe.report().entries[n-1]).toMatchObject({ accepted:false,recorded:true });
});

it("waits for in-flight settlement and refuses concurrent confirmation after cancellation", async () => {
  const f = await fixture();
  let release!: () => void;
  const wait = new Promise<void>(resolve => { release = resolve; });
  f.hooks.set(6,async () => { f.controller.abort(); await wait; });
  const run = f.run();
  try {
    await vi.waitFor(() => expect(f.signal.aborted).toBe(true));
    expect(f.probe.report().entries[5]).toMatchObject({settled:false,recorded:false});
    await f.probe.confirm(f.actor, new AbortController().signal);
  } finally { release(); await run; }
  expect(f.requests).toHaveLength(6);
  expect(f.probe.report().entries[5]).toMatchObject({accepted:false, settled:true, recorded:true});
});

it("fails on a competing connection before another request", async () => {
  const f = await fixture();
  f.hooks.set(4, async () => {
    await database.db.insert(schema.ebayConnections).values({ ownerId:f.actor.ownerId,id:randomUUID(),
      version:randomUUID(),configHash:"synthetic",status:"disconnected" });
  });
  await f.run();
  expect(f.requests).toHaveLength(4);
  expect(f.probe.report().phase).toBe("stopped");
});

it("stops on source drift after the empty read and before any writes", async () => {
  const f = await fixture();
  const probe = offerProbe(database.db, f.settings, async (call, _, observed) => {
    f.requests.push(call);
    const reply = f.replies[f.requests.length-1];
    Object.assign(observed,{ status:reply.status, settled:true, dispatch:"sent" });
    return reply;
  }, () => { if (f.requests.length === 5) throw Error("checkout changed"); });
  const target = await probe.start(f.actor,f.signal);
  await probe.callback(f.actor,new URL(target!).searchParams.get("state"),"synthetic",f.signal);
  await probe.confirm(f.actor,f.signal);
  expect(probe.report().phase).toBe("stopped");
  expect(f.requests).toHaveLength(5);
});

it.each([
  { change: {}, accepted: true },
  { change: { tax: { applyTax: true } }, accepted: false },
  { change: { listingPolicies: { eBayPlusIfEligible: true } }, accepted: false },
  { change: { status: "PUBLISHED" }, accepted: false },
  { change: { listingId: null }, accepted: false },
  { change: { offerId: "884" }, accepted: false },
])("retains the exact creation reference and consumes the final read %#", async ({ change, accepted }) => {
  const f = await fixture();
  const { item, offer } = f.settings.plan;
  f.replies[6] = json({ sku: item.sku, product: item.fields.product, availability: {
    shipToLocationAvailability: { quantity: 1, allocationByFormat: { auction: 0, fixedPrice: 1 }, availabilityDistributions: [] },
  } });
  f.replies[8] = json({ ...offer, status: "UNPUBLISHED", offerId: "883", listingDuration: "GTC",
    listingPolicies: { eBayPlusIfEligible: false }, tax: { applyTax: false }, pricingSummary: {},
    hideBuyerDetails: false, ...change });
  await f.run();
  await f.probe.confirm(f.actor, f.signal);
  expect(f.requests).toHaveLength(9);
  expect(f.requests[8]).toMatchObject({ method: "GET", path: "/sell/inventory/v1/offer/883" });
  const report = f.probe.report();
  expect(report).toMatchObject({ phase: accepted ? "observed" : "stopped", associated: false, retryAllowed: false });
  expect(report.entries[8]).toMatchObject({ committed: true, status: 200, accepted, recorded: true, settled: true });
  expect(JSON.stringify(report)).not.toMatch(/applyTax|eBayPlusIfEligible|offerId|listingPolicies/);
  expect((await database.pool.query("SELECT reference FROM offer_probe.outcome WHERE slot=8")).rows[0].reference).toBe("883");
  expect(await f.build().start(f.actor, f.signal)).toBeNull();
});
