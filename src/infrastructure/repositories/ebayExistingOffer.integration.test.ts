import { randomBytes, randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import { testUtils } from "better-auth/plugins";
import { eq, sql } from "drizzle-orm";
import { authOptions } from "../../auth/options";
import { EBAY_SCOPES } from "../../application/ebayConnection";
import { existingOfferWorkflow } from "../../application/ebayExistingOfferWorkflow";
import { inventoryDigest, normalizeInventoryEvidence } from "../../application/ebayInventoryPersistence";
import { ebaySku } from "../../application/ebayPreparationMapping";
import { disposableInventoryDatabase } from "../../test/disposableInventoryDatabase";
import { listingFixture } from "../../test/fixtures";
import * as schema from "../db/schema";
import { DrizzleListingRepository } from "./drizzleListingRepository";
import { DrizzleExistingOfferStore, existingOfferHistory } from "./drizzleEbayExistingOffer";

vi.mock("server-only", () => ({}));
vi.mock("@vercel/blob", () => { throw Error("No storage"); });
vi.mock("../ebay/ebayClient", () => { throw Error("No marketplace"); });
let isolated: Awaited<ReturnType<typeof disposableInventoryDatabase>>;
const config = inventoryDigest("synthetic");
const scopes = [...EBAY_SCOPES, EBAY_SCOPES[0] + "/sell.account.readonly", EBAY_SCOPES[0] + "/sell.inventory"];
const json = (body: unknown, status = 200) => ({ status, bytes: Buffer.from(JSON.stringify(body)), mime: "application/json" });
const blocked = vi.fn(() => { throw Error("No provider access"); });
beforeAll(async () => { isolated = await disposableInventoryDatabase(); }, 30_000);
beforeEach(() => vi.stubGlobal("fetch", blocked));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); expect(blocked).not.toHaveBeenCalled(); });
afterAll(async () => { if (isolated) await isolated.close(); });

async function fixture() {
  const { db, pool } = isolated;
  const auth = betterAuth({ ...authOptions(db, { BETTER_AUTH_URL: "http://127.0.0.1:3100",
    BETTER_AUTH_SECRET: randomBytes(32).toString("hex"), GITHUB_CLIENT_ID: "synthetic", GITHUB_CLIENT_SECRET: "synthetic" }),
    plugins: [testUtils()] });
  const test = (await auth.$context).test;
  const owner = (await test.saveUser(test.createUser())).id;
  let user = await test.login({ userId: owner });
  const session = async () => {
    const s = await auth.api.getSession({ headers: user.headers, query: { disableRefresh: true } });
    return s ? { owner: s.user.id, sessionId: s.session.id } : null;
  };
  const seller = inventoryDigest(owner);
  const envelope = { ciphertext: "synthetic", iv: "synthetic", tag: "synthetic", keyVersion: 1 as const };
  await db.insert(schema.ebayConnections).values({
    ownerId: owner, id: randomUUID(), version: randomUUID(), sellerId: seller, sellerLabel: "Synthetic",
    configHash: config, status: "connected", scopes, access: envelope, refresh: envelope,
    connectedAt: sql`clock_timestamp()`, accessExpiresAt: sql`clock_timestamp()+interval '1 hour'`,
    refreshExpiresAt: sql`clock_timestamp()+interval '1 day'`,
  });
  const listings = new DrizzleListingRepository(db);
  const listing = await listings.create(owner, listingFixture());
  const sku = ebaySku(listing.id), revision = inventoryDigest(randomUUID());
  const link = { ownerId: owner, listingId: listing.id, sku, sellerKey: seller, revision };
  const item = { sku, product: { title: listing.title }, availability: { shipToLocationAvailability: {
    quantity: 1, allocationByFormat: { auction: 0, fixedPrice: 1 }, availabilityDistributions: [],
  } } };
  const payload = { sku, marketplaceId: "EBAY_US", format: "FIXED_PRICE", includeCatalogProductDetails: false };
  const id = "35791357";
  const offer = { ...payload, offerId: id, status: "UNPUBLISHED", hideBuyerDetails: false, listingDuration: "GTC",
    listingPolicies: { eBayPlusIfEligible: false }, tax: { applyTax: false }, pricingSummary: {} };
  const remote = { revision, offers: 0 };
  const provider = {
    managedLink: vi.fn(async () => ({ ...link })),
    registration: vi.fn(async () => json({ sellerRegistrationCompleted: true })),
    programs: vi.fn(async () => json({ programs: [{ programType: "SELLING_POLICY_MANAGEMENT" }] })),
    readItem: vi.fn(async () => json(item)),
    readAllOffers: vi.fn(async () => json({ total: 0, offers: [] })),
    createIfUnchanged: vi.fn(async (target: { sellerKey: string }, expected: string, body: unknown) => {
      if (target.sellerKey !== seller || remote.revision !== expected || remote.offers !== 0) return json({}, 409);
      expect(body).toEqual(payload);
      remote.offers++;
      return json({ offerId: id }, 201);
    }),
    readOffer: vi.fn(async (target: { sellerKey: string }, ref: string) => {
      if (target.sellerKey !== seller || ref !== id) throw Error();
      return json(offer);
    }),
  };
  const store = new DrizzleExistingOfferStore(db, config);
  const service = existingOfferWorkflow(store, provider, session);
  const prepare = () => service.prepare(listing.id);
  const run = async () => service.confirm((await prepare())!);
  const evidence = () => db.select().from(schema.ebayInventoryEvidence).where(eq(schema.ebayInventoryEvidence.ownerId, owner));
  return { db, pool, owner, seller, store, service, listing, listings, provider, prepare, run, item, payload, offer, remote, link, session, evidence,
    login: async (foreign = false) => { user = await test.login({ userId: foreign ? (await test.saveUser(test.createUser())).id : owner }); } };
}

it("commits only the offer, then recovers after restart from the exact recorded 201 under a fresh owner session", async () => {
  const f = await fixture();
  const history = () => existingOfferHistory(f.db, f.owner, f.listing.id);
  expect(await history()).toBe("none");
  const review = (await f.prepare())!;
  expect(review).toMatchObject({ action: "create", title: f.listing.title, sku: f.item.sku });
  expect(f.provider.readItem).not.toHaveBeenCalled();
  expect(await f.service.confirm(review)).toMatchObject({ state: "reference-saved", canRetry: false });
  expect(f.provider.createIfUnchanged).toHaveBeenCalledWith(expect.objectContaining({ sellerKey: f.seller, ownerId: f.owner }), f.link.revision, f.payload, expect.any(AbortSignal));
  expect(f.provider.readOffer).not.toHaveBeenCalled();
  expect(await history()).toBe("saved");
  expect(await existingOfferHistory(f.db, randomUUID(), f.listing.id)).toBe("none");
  await f.login();
  const restart = existingOfferWorkflow(new DrizzleExistingOfferStore(f.db, config), f.provider, f.session);
  const fresh = (await restart.prepare(f.listing.id))!;
  expect(fresh.action).toBe("verify");
  const result = await restart.confirm(fresh);
  expect(result).toEqual({ state: "observed-unpublished", ownership: "unproven", canPublish: false, canDelete: false, canReplace: false, canRetry: false });
  expect(f.provider.readOffer).toHaveBeenCalledWith(expect.objectContaining({ sellerKey: f.seller, ownerId: f.owner }), f.offer.offerId, expect.any(AbortSignal));
  expect(await f.prepare()).toBeNull();
  expect(await history()).toBe("observed");
  expect(f.provider.createIfUnchanged).toHaveBeenCalledTimes(1);
  expect(await f.listings.getById(f.owner, f.listing.id)).toEqual(f.listing);
  expect((await f.evidence()).map(e => e.envelope.httpStatus).sort()).toEqual([200, 201]);
  expect(await f.store.inventory.projection(f.owner, f.listing.id)).toMatchObject({ hold: "seller", canStage: false, canDelete: false });
});

it("refuses a copy, serializes distinct reviews, consumes duplicates and grants one read only", async () => {
  const f = await fixture();
  const first = (await f.prepare())!, second = (await f.prepare())!;
  expect((await f.service.confirm({ ...first })).state).toBe("blocked");
  await Promise.all([first, first, second].map(review => f.service.confirm(review)));
  expect(f.provider.createIfUnchanged).toHaveBeenCalledTimes(1);
  const a = (await f.prepare())!, b = (await f.prepare())!;
  await Promise.all([a,b].map(review => f.service.confirm(review)));
  expect(f.provider.readOffer).toHaveBeenCalledTimes(1);
});

it.each(["owner", "session", "edit", "version", "grant", "seller", "expiry", "delete", "platform"])(
  "blocks stale %s before any provider read", async kind => {
    const f = await fixture(), review = (await f.prepare())!;
    if (kind === "owner" || kind === "session") await f.login(kind === "owner");
    else if (kind === "edit") await f.pool.query("UPDATE listings SET title='changed' WHERE id=$1", [f.listing.id]);
    else if (kind === "delete") await f.listings.delete(f.owner, f.listing.id);
    else if (kind === "platform") await f.pool.query("UPDATE listings SET selected_platforms='{}' WHERE id=$1", [f.listing.id]);
    else await f.db.update(schema.ebayConnections).set(kind === "grant" ? { scopes: [...EBAY_SCOPES] } :
      kind === "version" ? { version: randomUUID() } : kind === "seller" ? { sellerId: inventoryDigest("another") } :
      { accessExpiresAt: new Date(0).toISOString() }).where(eq(schema.ebayConnections.ownerId, f.owner));
    expect((await f.service.confirm(review)).state).toBe("blocked");
    expect(f.provider.readItem).not.toHaveBeenCalled();
    expect(f.provider.createIfUnchanged).not.toHaveBeenCalled();
  });

it.each(["ownerId", "sellerKey", "listingId", "sku"] as const)("never adopts a matching item from a different %s", async field => {
  const f = await fixture();
  f.provider.managedLink.mockResolvedValue({ ...f.link, [field]: inventoryDigest("different") });
  expect(await f.prepare()).toBeNull();
  expect(f.provider.readItem).not.toHaveBeenCalled();
});

it.each([
  ["missing", {}, 404], ["wrong title", { product: { title: "Similar" } }, 200],
  ["group", { inventoryItemGroupKeys: ["other"] }, 200], ["location", { availability: {} }, 200],
] as const)("stops for %s inventory without creating or replacing any item", async (_, patch, status) => {
  const f = await fixture();
  f.provider.readItem.mockResolvedValue(json({ ...f.item, ...patch }, status));
  expect((await f.run()).state).toBe("needs-review");
  expect(f.provider.readAllOffers).not.toHaveBeenCalled();
  expect(f.provider.createIfUnchanged).not.toHaveBeenCalled();
  expect(await f.prepare()).toBeNull();
});

it.each([
  [404, { errors: [{ errorId: 25713 }] }], [500, {}], [200, { total: 1, offers: [{}] }],
  [200, { total: 0, offers: [], next: "more" }], [200, { offers: [] }],
] as const)("treats ambiguous or existing offers as a stop %#", async (status, data) => {
  const f = await fixture();
  f.provider.readAllOffers.mockResolvedValue(json(data, status));
  expect((await f.run()).state).toBe("needs-review");
  expect(f.provider.createIfUnchanged).not.toHaveBeenCalled();
});

it.each(["revision", "competing-offer"])("does not overwrite a racing %s after clean reads", async kind => {
  const f = await fixture();
  f.provider.readAllOffers.mockImplementation(async () => {
    if (kind === "revision") f.remote.revision = inventoryDigest("changed");
    else f.remote.offers = 1;
    return json({ total: 0, offers: [] });
  });
  expect((await f.run()).state).toBe("needs-review");
  expect(f.remote.offers).toBe(kind === "revision" ? 0 : 1);
  expect(await f.prepare()).toBeNull();
});

it("keeps a lost create result unknown and never guesses an ID or creates again", async () => {
  const f = await fixture();
  f.provider.createIfUnchanged.mockImplementation(async () => { f.remote.offers++; throw Error("lost"); });
  expect((await f.run()).state).toBe("needs-review");
  expect(await f.prepare()).toBeNull();
  expect(f.remote.offers).toBe(1);
  expect(f.provider.readOffer).not.toHaveBeenCalled();
  expect((await f.evidence())[0].envelope.related).toEqual([]);
});

it("retains an observed 201 after cancellation without confirming the offer", async () => {
  const f = await fixture(), stop = new AbortController();
  f.provider.createIfUnchanged.mockImplementation(async () => { stop.abort(); return json({ offerId: f.offer.offerId }, 201); });
  expect((await f.service.confirm((await f.prepare())!, stop.signal)).state).toBe("needs-review");
  expect((await f.evidence())[0].envelope.related).toEqual([{ kind: "offer", id: f.offer.offerId }]);
  expect(f.provider.readOffer).not.toHaveBeenCalled();
  expect((await f.prepare())?.action).toBe("verify");
});

it.each([{ status: "PUBLISHED" }, { listing: null }, { offerId: "999" }, { sku: "different" }, { tax: {} }])(
  "retains mismatched saved-ID evidence and prevents another attempt %#", async patch => {
    const f = await fixture();
    expect((await f.run()).state).toBe("reference-saved");
    f.provider.readOffer.mockResolvedValue(json({ ...f.offer, ...patch }));
    expect((await f.run()).state).toBe("needs-review");
    expect(await f.prepare()).toBeNull();
    expect((await f.evidence()).some(e => e.envelope.kind === "conflict")).toBe(true);
    expect(f.provider.createIfUnchanged).toHaveBeenCalledTimes(1);
  });

it.each(["lost", "committed"])("never repeats a POST after a %s acknowledgement", async kind => {
  const f = await fixture();
  const acknowledge = f.store.inventory.acknowledge.bind(f.store.inventory);
  vi.spyOn(f.store.inventory, "acknowledge").mockImplementationOnce(async (...args) => {
    if (kind === "committed") await acknowledge(...args);
    throw Error("lost acknowledgement");
  });
  expect((await f.run()).state).toBe("needs-review");
  expect((await f.prepare())?.action).toBe(kind === "committed" ? "verify" : undefined);
  expect(await existingOfferHistory(f.db, f.owner, f.listing.id)).toBe(kind === "committed" ? "saved" : "review");
  expect(f.provider.createIfUnchanged).toHaveBeenCalledTimes(1);
});

it("refuses conflicting late IDs and keeps history after listing removal", async () => {
  const f = await fixture();
  const ack = vi.spyOn(f.store.inventory, "acknowledge");
  expect((await f.run()).state).toBe("reference-saved");
  const [claim, record] = ack.mock.calls[0];
  await f.store.inventory.acknowledge(claim, { ...normalizeInventoryEvidence(record), related: [{ kind: "offer", id: "1234" }] });
  expect(await f.prepare()).toBeNull();
  expect(await existingOfferHistory(f.db, f.owner, f.listing.id)).toBe("review");
  await f.listings.delete(f.owner, f.listing.id);
  expect(await f.evidence()).toHaveLength(2);
  expect(await f.prepare()).toBeNull();
  expect(f.provider.readOffer).not.toHaveBeenCalled();
});

it("blocks stale recovery after the managed link changed, even when the body still matches", async () => {
  const f = await fixture();
  expect((await f.run()).state).toBe("reference-saved");
  f.provider.managedLink.mockResolvedValue({ ...f.link, revision: inventoryDigest("new incarnation") });
  expect(await f.prepare()).toBeNull();
  expect(f.provider.readOffer).not.toHaveBeenCalled();
});

it("keeps an irreversible intent but skips dispatch if access expires while the final listing lock waits", async () => {
  const f = await fixture();
  const lock = await f.pool.connect();
  const original = f.store.inventory.recordIntent.bind(f.store.inventory);
  let release!: () => void;
  const holding = new Promise<void>(resolve => { release = resolve; });
  vi.spyOn(f.store.inventory, "recordIntent").mockImplementation(async (...args) => {
    const claim = await original(...args);
    await f.pool.query("UPDATE ebay_connections SET access_expires_at=clock_timestamp()+interval '1200 milliseconds' WHERE owner_id=$1", [f.owner]);
    await lock.query("BEGIN");
    await lock.query("SELECT 1 FROM listings WHERE id=$1 FOR UPDATE", [f.listing.id]);
    release();
    return claim;
  });
  const operation = f.run();
  try {
    await Promise.race([holding, operation.then(() => { throw Error("No final wait"); })]);
    let waited = false;
    for (let i = 0; i < 100; i++) {
      const row = (await lock.query(`SELECT EXISTS (
        SELECT 1 FROM pg_stat_activity WHERE datname=current_database() AND pg_backend_pid()=ANY(pg_blocking_pids(pid))
      ) AS waiting, access_expires_at>clock_timestamp() AS live FROM ebay_connections WHERE owner_id=$1`, [f.owner])).rows[0];
      if (row.waiting && row.live) { waited = true; break; }
      await new Promise(resolve => setTimeout(resolve, 5));
    }
    expect(waited).toBe(true);
    await lock.query("SELECT pg_sleep(1.25)");
  } finally {
    await lock.query("ROLLBACK"); lock.release();
  }
  expect((await operation).state).toBe("needs-review");
  expect(f.provider.createIfUnchanged).not.toHaveBeenCalled();
  expect((await f.store.inventory.projection(f.owner, f.listing.id))?.hold).toBe("seller");
});

it("retains an updated draft and refuses stale verification after a response arrives", async () => {
  const f = await fixture();
  await f.run();
  f.provider.readOffer.mockImplementation(async () => {
    await f.pool.query("UPDATE listings SET updated_at=clock_timestamp()+interval '1 second' WHERE id=$1", [f.listing.id]);
    return json(f.offer);
  });
  expect((await f.run()).state).toBe("needs-review");
  expect(await existingOfferHistory(f.db, f.owner, f.listing.id)).toBe("review");
  expect(await f.prepare()).toBeNull();
});

it.each(["registration", "limit", "programs", "warnings"])("refuses seller prerequisite %s before item access", async kind => {
  const f = await fixture();
  if (kind === "registration") f.provider.registration.mockResolvedValue(json({ sellerRegistrationCompleted: false }));
  if (kind === "limit") f.provider.registration.mockResolvedValue(json({ sellerRegistrationCompleted: true, sellingLimit: { quantity: 0 } }));
  if (kind === "programs") f.provider.programs.mockResolvedValue(json({ programs: [] }));
  if (kind === "warnings") f.provider.programs.mockResolvedValue(json({ programs: [{ programType: "SELLING_POLICY_MANAGEMENT" }], warnings: [{}] }));
  expect((await f.run()).state).toBe("needs-review");
  expect(f.provider.readItem).not.toHaveBeenCalled();
  expect(f.provider.createIfUnchanged).not.toHaveBeenCalled();
});

it("blocks recovery under a new grant or listing and never exposes identifiers in the review", async () => {
  const f = await fixture();
  await f.run();
  const review = (await f.prepare())!;
  const display = JSON.stringify(review);
  for (const value of [f.seller, f.owner, f.offer.offerId, f.link.revision]) expect(display).not.toContain(value);
  await f.db.update(schema.ebayConnections).set({ version: randomUUID() }).where(eq(schema.ebayConnections.ownerId, f.owner));
  expect((await f.service.confirm(review)).state).toBe("needs-review");
  expect(await f.prepare()).toBeNull();
  expect(f.provider.readOffer).not.toHaveBeenCalled();
  expect(f.provider.createIfUnchanged).toHaveBeenCalledTimes(1);
});

it("checks the independent item link again at verification, before dispatch", async () => {
  const f = await fixture();
  await f.run();
  const review = (await f.prepare())!;
  f.provider.managedLink.mockResolvedValue({ ...f.link, revision: inventoryDigest("changed") });
  expect((await f.service.confirm(review)).state).toBe("needs-review");
  expect(f.provider.readOffer).not.toHaveBeenCalled();
});

it("does not dispatch after cancellation during inspection, or replay the review", async () => {
  const f = await fixture(), stop = new AbortController();
  const review = (await f.prepare())!;
  f.provider.readItem.mockImplementation(async () => { stop.abort(); return json(f.item); });
  expect((await f.service.confirm(review, stop.signal)).state).toBe("needs-review");
  expect((await f.service.confirm(review)).state).toBe("blocked");
  expect(f.provider.readAllOffers).not.toHaveBeenCalled();
  expect(f.provider.createIfUnchanged).not.toHaveBeenCalled();
});

it("never uses a different offer ID when the original cannot be read", async () => {
  const f = await fixture();
  await f.run();
  f.provider.readOffer.mockResolvedValue(json({}, 404));
  expect((await f.run()).state).toBe("needs-review");
  expect(await existingOfferHistory(f.db, f.owner, f.listing.id)).toBe("review");
  expect(f.provider.readOffer).toHaveBeenCalledTimes(1);
  expect(f.provider.readAllOffers).toHaveBeenCalledTimes(1);
  expect(f.provider.createIfUnchanged).toHaveBeenCalledTimes(1);
  expect(await f.prepare()).toBeNull();
});
