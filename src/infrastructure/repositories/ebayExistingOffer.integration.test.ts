import { randomBytes, randomUUID } from "node:crypto";
import { betterAuth } from "better-auth";
import { testUtils } from "better-auth/plugins";
import { eq, sql } from "drizzle-orm";
import { authOptions } from "../../auth/options";
import { EBAY_SCOPES } from "../../application/ebayConnection";
import { attestedSellerWorkflow, existingOfferWorkflow, singleSellerOfferWorkflow } from "../../application/ebayExistingOfferWorkflow";
import { inventoryDigest, normalizeInventoryEvidence } from "../../application/ebayInventoryPersistence";
import { singleSellerReview } from "../../application/ebaySingleSellerReview";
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

it.each(["managed", "attested"])("keeps %s intent but skips dispatch if access expires while the final listing lock waits", async policy => {
  const f = policy === "managed" ? await fixture() : await attestedFixture();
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
  const operation = "flow" in f ? f.flow.confirm(await f.choose(), undefined, checked) : f.run();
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
  expect("flow" in f ? f.provider.createUnpublished : f.provider.createIfUnchanged).not.toHaveBeenCalled();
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

async function exclusiveFixture() {
  const f = await fixture();
  const pin = { ownerId: f.owner, sellerKey: f.seller };
  const provider = {
    registration: f.provider.registration, programs: f.provider.programs,
    readItem: f.provider.readItem, readOffer: f.provider.readOffer,
    inspectCompetition: vi.fn(async (): Promise<{
      offers: ReturnType<typeof json>; groups: "none" | "unknown"; listings: "none" | "present";
    }> => ({ offers: json({ total: 0, offers: [] }), groups: "none", listings: "none" })),
    createUnpublished: vi.fn(async () => json({ offerId: f.offer.offerId }, 201)),
  };
  const start = () => singleSellerOfferWorkflow(new DrizzleExistingOfferStore(f.db, config), provider, f.session, pin);
  const flow = singleSellerOfferWorkflow(f.store, provider, f.session, pin);
  const inspect = () => flow.inspect(f.listing.id);
  const choice = async () => {
    const candidate = await inspect();
    if (candidate?.action !== "select") throw Error("Expected one existing item");
    return candidate;
  };
  const select = async () => {
    const review = await flow.select(await choice());
    if (!review) throw Error("Expected a separate confirmation");
    return review;
  };
  return { ...f, pin, exclusive: provider, flow, start, inspect, choice, select };
}

describe("single-seller V1 with explicit selection and no inventory writer", () => {
  it("requires a one-use item choice and separate confirmation, then permits only saved-ID recovery", async () => {
    const f = await exclusiveFixture();
    const choice = await f.choice();
    expect(choice).toMatchObject({ sku: f.item.sku, title: f.listing.title, quantity: 1 });
    expect(await f.flow.select({ ...choice })).toBeNull();
    expect(await f.start().select(choice)).toBeNull();
    const review = (await f.flow.select(choice))!;
    expect(review.confirmation).toContain("exclusive");
    expect(review.confirmation).toContain("duplicate");
    expect(await f.flow.select(choice)).toBeNull();
    for (const value of [f.seller, f.owner, f.offer.offerId]) expect(JSON.stringify(review)).not.toContain(value);
    expect((await f.flow.confirm({ ...review })).state).toBe("blocked");
    expect(f.exclusive.createUnpublished).not.toHaveBeenCalled();
    expect(await f.evidence()).toHaveLength(0);
    expect(await f.flow.confirm(review)).toMatchObject({ state: "reference-saved", canRetry: false, ownership: "unproven" });
    expect((await f.flow.confirm(review)).state).toBe("blocked");
    const target = expect.objectContaining({ sellerKey: f.seller, ownerId: f.owner, environment: "sandbox" });
    expect(f.exclusive.readItem).toHaveBeenCalledTimes(2);
    expect(f.exclusive.readItem).toHaveBeenCalledWith(target, f.item.sku, expect.any(AbortSignal));
    expect(f.exclusive.inspectCompetition).toHaveBeenCalledWith(target, f.item.sku, expect.any(AbortSignal));
    expect(f.exclusive.createUnpublished).toHaveBeenCalledWith(target, f.payload, expect.any(AbortSignal));
    expect(f.provider.createIfUnchanged).not.toHaveBeenCalled();
    expect(f.provider.managedLink).not.toHaveBeenCalled();
    expect(await f.prepare()).toBeNull();
    await f.login();
    const restart = f.start();
    const verification = await restart.inspect(f.listing.id);
    if (verification?.action !== "verify") throw Error("No saved reference");
    expect((await restart.confirm(verification)).state).toBe("observed-unpublished");
    expect(f.exclusive.readOffer).toHaveBeenCalledWith(target, f.offer.offerId, expect.any(AbortSignal));
    expect(await f.inspect()).toBeNull();
    expect(f.exclusive.createUnpublished).toHaveBeenCalledTimes(1);
    expect(f.exclusive.readItem).toHaveBeenCalledTimes(2);
    expect(await existingOfferHistory(f.db, f.owner, f.listing.id)).toBe("observed");
    expect(await f.store.inventory.projection(f.owner, f.listing.id)).toMatchObject({ hold: "seller", canStage: false, canDelete: false });
  });

  it.each(["owner", "seller", "other-session", "changed-listing", "missing", "other-sku", "other-title"])(
    "refuses selection for %s", async kind => {
      const f = await exclusiveFixture();
      if (kind === "owner" || kind === "seller") {
        if (kind === "owner") f.pin.ownerId = randomUUID();
        else f.pin.sellerKey = inventoryDigest("another");
        const wrong = f.start();
        Object.assign(f.pin, { ownerId: f.owner, sellerKey: f.seller });
        expect(await wrong.inspect(f.listing.id)).toBeNull();
        expect(f.exclusive.readItem).not.toHaveBeenCalled();
      } else if (kind === "other-session" || kind === "changed-listing") {
        const choice = await f.choice();
        if (kind === "other-session") await f.login();
        else await f.pool.query("UPDATE listings SET title='Changed' WHERE id=$1", [f.listing.id]);
        expect(await f.flow.select(choice)).toBeNull();
      } else {
        f.exclusive.readItem.mockResolvedValue(kind === "missing" ? json({}, 404) :
          json({ ...f.item, ...kind === "other-sku" ? { sku: "other" } : { product: { title: "Similar" } } }));
        expect(await f.inspect()).toBeNull();
      }
      expect(f.exclusive.createUnpublished).not.toHaveBeenCalled();
      expect(await f.evidence()).toHaveLength(0);
    });

  it.each(["quantity", "allocation", "offer", "group", "listing", "25713", "partial", "cancel", "connection"])(
    "stops on %s at the last checks without falling back or repeating", async kind => {
      const f = await exclusiveFixture(), stop = new AbortController();
      const review = await f.select();
      if (kind === "quantity" || kind === "allocation") {
        f.exclusive.readItem.mockResolvedValue(json({ ...f.item, availability: {
          shipToLocationAvailability: { quantity: kind === "quantity" ? 2 : 1 },
        } }));
      }
      f.exclusive.inspectCompetition.mockImplementation(async () => {
        if (kind === "cancel") stop.abort();
        if (kind === "connection") await f.db.update(schema.ebayConnections).set({ version: randomUUID() })
          .where(eq(schema.ebayConnections.ownerId, f.owner));
        return {
          offers: kind === "offer" ? json({ total: 1, offers: [f.offer] }) :
            kind === "25713" ? json({ errors: [{ errorId: 25713 }] }, 404) :
            kind === "partial" ? json({ offers: [] }) : json({ offers: [], total: 0 }),
          groups: kind === "group" ? "unknown" : "none",
          listings: kind === "listing" ? "present" : "none",
        };
      });
      expect((await f.flow.confirm(review, stop.signal)).state).toBe("needs-review");
      expect(f.exclusive.createUnpublished).not.toHaveBeenCalled();
      expect(f.provider.createIfUnchanged).not.toHaveBeenCalled();
      expect(await f.inspect()).toBeNull();
    });

  it("never adopts an offer created under the managed-item policy", async () => {
    const f = await exclusiveFixture();
    expect((await f.run()).state).toBe("reference-saved");
    expect(await f.inspect()).toBeNull();
    expect(f.exclusive.readOffer).not.toHaveBeenCalled();
  });

  it("serializes distinct confirmations and preserves a lost response across restart", async () => {
    const f = await exclusiveFixture();
    const first = await f.select(), second = await f.select();
    f.exclusive.createUnpublished.mockImplementation(async () => { throw Error("lost response"); });
    await Promise.all([first, first, second].map(review => f.flow.confirm(review)));
    expect(f.exclusive.createUnpublished).toHaveBeenCalledTimes(1);
    expect(await f.start().inspect(f.listing.id)).toBeNull();
    expect(await existingOfferHistory(f.db, f.owner, f.listing.id)).toBe("review");
  });

  it("records only a reference even if another client creates an offer after the final read", async () => {
    const f = await exclusiveFixture();
    f.exclusive.createUnpublished.mockImplementation(async () => {
      f.remote.offers = 2;
      return json({ offerId: f.offer.offerId }, 201);
    });
    expect(await f.flow.confirm(await f.select())).toMatchObject({ state: "reference-saved", canRetry: false,
      ownership: "unproven", canPublish: false, canDelete: false, canReplace: false });
    expect(f.remote.offers).toBe(2);
    expect((await f.inspect())?.action).toBe("verify");
    expect(f.exclusive.createUnpublished).toHaveBeenCalledTimes(1);
  });
});

it("requires distinct expiring server tickets through selection, explicit creation and saved-ID recovery", async () => {
  const f = await exclusiveFixture();
  const route = singleSellerReview(f.flow);
  const run = (input: unknown) => route(f.listing.id, input);
  const item = await run({ action: "inspect" });
  if (item.action !== "select") throw Error();
  const select = { action: "select", ticket: item.ticket };
  expect(await route(randomUUID(), select)).toMatchObject({ outcome: "blocked" });
  expect(await run({ ...select, sku: f.item.sku })).toMatchObject({ outcome: "blocked" });
  const review = await run(select);
  if (review.action !== "create") throw Error();
  expect(review.ticket).not.toBe(item.ticket);
  expect(await run(select)).toMatchObject({ outcome: "blocked" });
  const create = { action: "create", ticket: review.ticket, exclusive: true };
  expect(await run({ ...create, exclusive: false })).toMatchObject({ outcome: "blocked" });
  expect(await run({ ...create, ownerId: f.owner })).toMatchObject({ outcome: "blocked" });
  expect(f.exclusive.createUnpublished).not.toHaveBeenCalled();
  const outcomes = await Promise.all([run(create), run(create)]);
  expect(outcomes).toContainEqual({ action: "done", outcome: "reference-saved" });
  expect(outcomes).toContainEqual({ action: "done", outcome: "blocked" });
  await f.login();
  const restart = singleSellerReview(f.start());
  const recovery = await restart(f.listing.id, { action: "inspect" });
  if (recovery.action !== "verify") throw Error();
  expect(JSON.stringify(recovery)).not.toContain(f.offer.offerId);
  expect(await restart(f.listing.id, { action: "verify", ticket: recovery.ticket }))
    .toEqual({ action: "done", outcome: "observed-unpublished" });
  expect(f.exclusive.createUnpublished).toHaveBeenCalledTimes(1);
});

it.each(["cancel", "wrong-step", "expiry", "session"])("refuses a ticket after %s", async kind => {
  const f = await exclusiveFixture();
  const route = singleSellerReview(f.flow);
  const run = (input: unknown) => route(f.listing.id, input);
  const item = await run({ action: "inspect" });
  if (item.action !== "select") throw Error();
  const review = await run({ action: "select", ticket: item.ticket });
  if (review.action !== "create") throw Error();
  const ticket = review.ticket;
  if (kind === "expiry") vi.spyOn(Date, "now").mockReturnValue(Date.parse(review.expiresAt));
  if (kind === "session") await f.login();
  if (kind === "cancel") expect(await run({ action: "cancel", ticket })).toMatchObject({ outcome: "cancelled" });
  if (kind === "wrong-step") expect(await run({ action: "verify", ticket })).toMatchObject({ outcome: "blocked" });
  expect(await run({ action: "create", ticket, exclusive: true })).toMatchObject({ outcome: "blocked" });
  expect(f.exclusive.createUnpublished).not.toHaveBeenCalled();
});

type Seller = Awaited<ReturnType<typeof exclusiveFixture>>;

async function anotherDraft(f: Seller, offerId: string) {
  const listing = await f.listings.create(f.owner, listingFixture());
  const sku = ebaySku(listing.id);
  const provider = {
    ...f.exclusive,
    readItem: vi.fn(async () => json({ ...f.item, sku, product: { title: listing.title } })),
    createUnpublished: vi.fn(async () => json({ offerId }, 201)),
    readOffer: vi.fn(async () => json({ ...f.offer, sku, offerId })),
  };
  const flow = singleSellerOfferWorkflow(f.store, provider, f.session, f.pin);
  const inspect = () => flow.inspect(listing.id);
  async function select() {
    const item = await inspect();
    if (item?.action !== "select") throw Error("Item unavailable");
    const review = await flow.select(item);
    if (!review) throw Error("Selection unavailable");
    return review;
  }
  return { flow, inspect, select, listing, sku, provider };
}

async function verifyReference(f: Pick<Seller, "inspect" | "flow">) {
  const review = await f.inspect();
  if (review?.action !== "verify") throw Error("Expected verification only");
  expect((await f.flow.confirm(review)).state).toBe("observed-unpublished");
}

async function complete(f: Pick<Seller, "inspect" | "flow" | "select">) {
  expect((await f.flow.confirm(await f.select())).state).toBe("reference-saved");
  await verifyReference(f);
}

describe("prospective offer sequence under one seller lock", () => {
  it("allows three different items only with fresh review and exact verification between them", async () => {
    const f = await exclusiveFixture();
    const second = await anotherDraft(f, "2222"), third = await anotherDraft(f, "3333");
    const stale = await second.select();
    expect((await f.flow.confirm(await f.select())).state).toBe("reference-saved");
    expect(await second.inspect()).toBeNull();
    await f.login();
    await verifyReference(f);
    const other = await third.select();
    expect((await second.flow.confirm(stale)).state).toBe("blocked");
    await complete(second);
    expect((await third.flow.confirm(other)).state).toBe("blocked");
    await complete(third);
    for (const item of [f, second, third]) {
      expect(await item.inspect()).toBeNull();
      expect(await existingOfferHistory(f.db, f.owner, item.listing.id)).toBe("observed");
      expect(await f.store.inventory.projection(f.owner, item.listing.id)).toMatchObject({
        hold: "seller", canStage: false, canDelete: false,
      });
    }
    const rows = await f.pool.query("SELECT offer_predecessors FROM ebay_inventory_attempts WHERE owner_id=$1 AND intent_at IS NOT NULL ORDER BY ordinal", [f.owner]);
    expect(rows.rows.map(row => row.offer_predecessors)).toEqual([0, 1, 2]);
    expect(second.provider.createUnpublished).toHaveBeenCalledExactlyOnceWith(expect.anything(),
      { ...f.payload, sku: second.sku }, expect.any(AbortSignal));
    expect(third.provider.createUnpublished).toHaveBeenCalledTimes(1);
  });

  it("allows at most one of two concurrently confirmed different drafts", async () => {
    const f = await exclusiveFixture();
    await complete(f);
    const a = await anotherDraft(f, "2222"), b = await anotherDraft(f, "3333");
    const [one, two] = await Promise.all([a.select(), b.select()]);
    const results = await Promise.all([a.flow.confirm(one), b.flow.confirm(two)]);
    expect(results.filter(x => x.state === "reference-saved")).toHaveLength(1);
    expect(a.provider.createUnpublished.mock.calls.length + b.provider.createUnpublished.mock.calls.length).toBe(1);
  });

  it.each(["legacy", "lost", "published", "wrong-id", "before-send", "after-send"])(
    "refuses another SKU with %s history", async kind => {
      const f = await exclusiveFixture(), other = await anotherDraft(f, "2222");
      if (kind === "legacy") {
        // Ordinary managed creation still gets a permanent, non-qualifying hold.
        await f.run();
        expect((await f.run()).state).toBe("observed-unpublished");
      } else {
        const stop = new AbortController();
        if (kind === "lost") f.exclusive.createUnpublished.mockRejectedValueOnce(Error("lost"));
        if (kind === "before-send") f.exclusive.inspectCompetition.mockImplementationOnce(async () => {
          stop.abort();
          return { offers: json({ total: 0, offers: [] }), groups: "none", listings: "none" };
        });
        if (kind === "after-send") f.exclusive.createUnpublished.mockImplementationOnce(async () => {
          stop.abort();
          return json({ offerId: f.offer.offerId }, 201);
        });
        const result = await f.flow.confirm(await f.select(), stop.signal);
        if (kind === "published" || kind === "wrong-id") {
          const verify = await f.inspect();
          if (verify?.action !== "verify") throw Error();
          f.exclusive.readOffer.mockResolvedValue(json({ ...f.offer, ...(kind === "published" ?
            { status: "PUBLISHED" } : { offerId: "765" }) }));
          expect((await f.flow.confirm(verify)).state).toBe("needs-review");
        } else expect(result.state).toBe("needs-review");
        expect(f.exclusive.createUnpublished).toHaveBeenCalledTimes(kind === "before-send" ? 0 : 1);
      }
      expect(await other.inspect()).toBeNull();
      expect(other.provider.readItem).not.toHaveBeenCalled();
    });

  it.each(["detached", "edited", "connection", "late", "conflict"])(
    "invalidates a later selection after %s evidence on the first listing", async kind => {
      const f = await exclusiveFixture();
      const ack = vi.spyOn(f.store.inventory, "acknowledge");
      await complete(f);
      const other = await anotherDraft(f, "2222"), review = await other.select();
      if (kind === "detached") await f.listings.delete(f.owner, f.listing.id);
      else if (kind === "edited") await f.pool.query("UPDATE listings SET updated_at=clock_timestamp() WHERE id=$1", [f.listing.id]);
      else if (kind === "connection") await f.db.update(schema.ebayConnections).set({ version: randomUUID() })
        .where(eq(schema.ebayConnections.ownerId, f.owner));
      else {
        const [claim, fact] = ack.mock.calls[0];
        const record = normalizeInventoryEvidence(fact);
        const added = await f.store.inventory.acknowledge(claim, { ...record, code: kind === "conflict" ? "conflict" : "none",
          related: [{ kind: "offer", id: "666" }] });
        expect(added.late).toBe(true);
      }
      expect((await other.flow.confirm(review)).state).toBe("blocked");
      expect(await other.inspect()).toBeNull();
      expect(other.provider.createUnpublished).not.toHaveBeenCalled();
    });

  it("does not verify the same offer ID on a different SKU", async () => {
    const f = await exclusiveFixture();
    await complete(f);
    const other = await anotherDraft(f, f.offer.offerId);
    expect((await other.flow.confirm(await other.select())).state).toBe("needs-review");
    expect(await other.inspect()).toBeNull();
    await expect((await anotherDraft(f, "3333")).inspect()).resolves.toBeNull();
    expect(other.provider.readOffer).not.toHaveBeenCalled();
  });
});

it("keeps the generic writer blocked, rejects stale counts and guards intent even after claim", async () => {
  const f = await exclusiveFixture();
  const ack = vi.spyOn(f.store.inventory, "acknowledge");
  await complete(f);
  const other = await anotherDraft(f, "2222");
  const actor = (await f.session())!;
  const { binding } = await f.store.snapshot(actor, other.listing.id, undefined, "exclusive");
  const input = {
    ownerId: actor.owner, sessionId: actor.sessionId, listingId: other.listing.id,
    listingVersion: binding.listingVersion, connectionId: binding.connectionId,
    connectionVersion: binding.connectionVersion, grantHash: binding.grantHash, configHash: binding.configHash,
    operation: "initial-stage" as const, actionHash: inventoryDigest(randomUUID()),
  };
  await expect(f.store.inventory.claim(input)).rejects.toThrow();
  await expect(f.store.inventory.claimOffer(input, 0)).rejects.toThrow();
  await expect(f.store.inventory.claimOffer(input, 2)).rejects.toThrow();
  const claim = await f.store.inventory.claimOffer(input, 1);
  await expect(f.pool.query("UPDATE ebay_inventory_attempts SET offer_predecessors=NULL,revision=revision+1 WHERE id=$1",
    [claim.id])).rejects.toThrow(/Immutable Inventory/);
  const intent = { payloadDigest: inventoryDigest("synthetic"), mediaManifestDigest: inventoryDigest("other operation") };
  await expect(f.store.inventory.recordIntent(claim, intent, input)).rejects.toThrow();
  const [parent, fact] = ack.mock.calls[0];
  await f.store.inventory.acknowledge(parent, { ...normalizeInventoryEvidence(fact), code: "conflict" });
  await expect(f.store.inventory.recordIntent(claim, {
    ...intent, mediaManifestDigest: inventoryDigest("existing-item-offer-v1:no-media"),
  }, input)).rejects.toThrow();
  const row = (await f.pool.query("SELECT intent_at,state,offer_predecessors FROM ebay_inventory_attempts WHERE id=$1",
    [claim.id])).rows[0];
  expect(row).toEqual({ intent_at: null, state: "preparing", offer_predecessors: 1 });
});

it("refuses a different owner after the original seller connection is removed", async () => {
  const first = await exclusiveFixture();
  await complete(first);
  await first.db.delete(schema.ebayConnections).where(eq(schema.ebayConnections.ownerId, first.owner));
  const next = await exclusiveFixture();
  await next.db.update(schema.ebayConnections).set({ sellerId: first.seller }).where(eq(schema.ebayConnections.ownerId, next.owner));
  const flow = singleSellerOfferWorkflow(next.store, next.exclusive, next.session, { ownerId: next.owner, sellerKey: first.seller });
  expect(await flow.inspect(next.listing.id)).toBeNull();
  expect(next.exclusive.readItem).not.toHaveBeenCalled();
  expect(next.exclusive.createUnpublished).not.toHaveBeenCalled();
  expect(await existingOfferHistory(next.db, next.owner, first.listing.id)).toBe("none");
});

async function inventoryReview() {
  const f = await exclusiveFixture();
  const items = ["Blue_001", "Blue_002"].map(sku => ({ ...f.item, sku }));
  const offers = new Map<string, string>();
  const provider = {
    ...f.exclusive,
    listInventory: vi.fn(async () => json({ sellerKey: f.seller, total: items.length, items })),
    readItem: vi.fn(async (_binding: unknown, sku: string) => json(items.find(item => item.sku === sku))),
    createUnpublished: vi.fn(async (_binding: unknown, offer: { sku: string }) => {
      const offerId = String(offers.size + 100);
      offers.set(offerId, offer.sku);
      return json({ offerId }, 201);
    }),
    readOffer: vi.fn(async (_binding: unknown, id: string) => json({ ...f.offer, offerId: id, sku: offers.get(id) })),
  };
  const start = () => singleSellerOfferWorkflow(new DrizzleExistingOfferStore(f.db, config), provider, f.session, f.pin);
  const flow = start();
  async function choose(id = f.listing.id) {
    const list = await flow.inspect(id);
    if (list?.action !== "choose") throw Error("Expected item choices");
    return list;
  }
  return { ...f, items, provider, start, flow, choose };
}

describe("selecting inventory by server-issued options", () => {
  it("creates only for the chosen SKU, recovers by ID after restart, then permits a different item", async () => {
    const f = await inventoryReview();
    const run = singleSellerReview(f.flow);
    const id = f.listing.id;
    const list = await run(id, { action: "inspect" });
    if (list.action !== "choose") throw Error();
    expect(list.options.map(o => o.sku)).toEqual(["Blue_001", "Blue_002"]);
    expect(JSON.stringify(list)).not.toContain(f.seller);
    const choose = { action: "choose", ticket: list.ticket, option: list.options[1].id };
    expect(await run(id, { ...choose, sku: "Blue_001" })).toMatchObject({ outcome: "blocked" });
    const review = await run(id, choose);
    if (review.action !== "create") throw Error();
    expect(review.sku).toBe("Blue_002");
    expect(await run(id, choose)).toMatchObject({ outcome: "blocked" });
    expect(f.provider.createUnpublished).not.toHaveBeenCalled();
    const confirm = { action: "create", ticket: review.ticket, exclusive: true };
    expect(await run(id, confirm)).toMatchObject({ outcome: "reference-saved" });
    expect(await run(id, confirm)).toMatchObject({ outcome: "blocked" });
    expect(f.provider.readItem).toHaveBeenCalledWith(expect.anything(), "Blue_002", expect.any(AbortSignal));
    expect(f.provider.inspectCompetition).toHaveBeenCalledWith(expect.anything(), "Blue_002", expect.any(AbortSignal));
    expect(f.provider.createUnpublished).toHaveBeenCalledWith(expect.anything(),
      { ...f.payload, sku: "Blue_002" }, expect.any(AbortSignal));

    const next = await f.listings.create(f.owner, listingFixture());
    expect(await f.flow.inspect(next.id)).toBeNull();
    await f.login();
    const restarted = f.start();
    await verifyReference({ flow: restarted, inspect: () => restarted.inspect(id) });
    expect(f.provider.listInventory).toHaveBeenCalledTimes(1);
    expect(f.provider.readOffer).toHaveBeenCalledWith(expect.anything(), "100", expect.any(AbortSignal));
    expect(await existingOfferHistory(f.db, f.owner, id)).toBe("observed");
    const second = await f.choose(next.id);
    expect(second.options.map(o => o.sku)).toEqual(["Blue_001"]);
    const selected = await f.flow.select(second, second.options[0].id);
    expect((await f.flow.confirm(selected!)).state).toBe("reference-saved");
    await verifyReference({ flow: f.flow, inspect: () => f.flow.inspect(next.id) });
    expect(f.provider.createUnpublished).toHaveBeenCalledTimes(2);
    const { rows } = await f.pool.query("SELECT sku,hold FROM ebay_inventory_resources WHERE owner_id=$1 ORDER BY sku",[f.owner]);
    expect(rows).toEqual(f.items.map(({ sku }) => ({ sku, hold: "seller" })));
  });

  it("blocks forged and cross-list options, stale sessions and replay of any sibling", async () => {
    const f = await inventoryReview();
    const one = await f.choose(), two = await f.choose();
    expect(await f.flow.select({ ...one }, one.options[0].id)).toBeNull();
    expect(await f.flow.select(one, two.options[1].id)).toBeNull();
    expect(await f.flow.select(one, one.options[0].id)).toBeNull();
    await f.login();
    expect(await f.flow.select(two, two.options[0].id)).toBeNull();
    const three = await f.choose();
    await f.login(true);
    expect(await f.flow.select(three, three.options[0].id)).toBeNull();
    expect(f.provider.readItem).not.toHaveBeenCalled();
    expect(f.provider.createUnpublished).not.toHaveBeenCalled();
  });

  it("never falls back on an empty, failed or incomplete inventory response", async () => {
    const f = await inventoryReview();
    for (const reply of [json({ sellerKey: f.seller, total: 0, items: [] }), json({}, 404),
      json({ sellerKey: f.seller, total: 3, items: f.items })]) {
      f.provider.listInventory.mockResolvedValueOnce(reply);
      expect(await f.flow.inspect(f.listing.id)).toBeNull();
    }
    expect(f.provider.readItem).not.toHaveBeenCalled();
    expect(f.provider.createUnpublished).not.toHaveBeenCalled();
  });

  it.each(["sku", "locale", "quantity"])("refuses a changed %s before creating an offer", async change => {
    const f = await inventoryReview();
    const list = await f.choose();
    const review = await f.flow.select(list, list.options[0].id);
    const item = f.items[0];
    f.provider.readItem.mockResolvedValueOnce(json(change === "sku" ? f.items[1] : change === "locale" ?
      { ...item, locale: "en-US" } : { ...item, availability: { shipToLocationAvailability: { quantity: 2 } } }));
    expect((await f.flow.confirm(review!)).state).toBe("needs-review");
    expect(f.provider.createUnpublished).not.toHaveBeenCalled();
    expect(await f.flow.inspect(f.listing.id)).toBeNull();
  });

  it("keeps the seller on hold when the recorded offer now points at the other item", async () => {
    const f = await inventoryReview();
    const list = await f.choose();
    const review = await f.flow.select(list, list.options[0].id);
    expect((await f.flow.confirm(review!)).state).toBe("reference-saved");
    const read = await f.flow.inspect(f.listing.id);
    if (read?.action !== "verify") throw Error();
    f.provider.readOffer.mockResolvedValueOnce(json({ ...f.offer, offerId: "100", sku: "Blue_002" }));
    expect((await f.flow.confirm(read)).state).toBe("needs-review");
    const other = await f.listings.create(f.owner, listingFixture());
    expect(await f.flow.inspect(other.id)).toBeNull();
    expect(f.provider.createUnpublished).toHaveBeenCalledTimes(1);
  });

  it("allows at most one draft to consume a shared SKU in competing reviews", async () => {
    const f = await inventoryReview();
    const other = await f.listings.create(f.owner, listingFixture());
    const reviews = await Promise.all([f.listing.id, other.id].map(async id => {
      const list = await f.choose(id);
      return f.flow.select(list, list.options[0].id);
    }));
    const results = await Promise.all(reviews.map(review => f.flow.confirm(review!)));
    expect(results.map(r => r.state).sort()).toEqual(["blocked", "reference-saved"]);
    expect(f.provider.createUnpublished).toHaveBeenCalledTimes(1);
  });
});

it("rolls back direct claims for a case alias or a second SKU on the same draft under the seller lock", async () => {
  const f = await inventoryReview();
  const actor = (await f.session())!;
  const { binding } = await f.store.snapshot(actor, f.listing.id, undefined, "exclusive");
  const list = await f.choose();
  const review = await f.flow.select(list, list.options[0].id);
  expect((await f.flow.confirm(review!)).state).toBe("reference-saved");
  await verifyReference({ flow: f.flow, inspect: () => f.flow.inspect(f.listing.id) });
  const other = await f.listings.create(f.owner, listingFixture());
  const next = await f.store.snapshot(actor, other.id, undefined, "exclusive");
  const claim = (draft: typeof binding, sku: string) => f.store.inventory.claimOffer({
    ownerId: actor.owner, sessionId: actor.sessionId, listingId: draft.listingId,
    listingVersion: draft.listingVersion, connectionId: draft.connectionId,
    connectionVersion: draft.connectionVersion, grantHash: draft.grantHash, configHash: draft.configHash,
    operation: "initial-stage", actionHash: inventoryDigest(randomUUID()),
  }, 1, sku);
  await expect(claim(next.binding, "BLUE_001")).rejects.toThrow();
  await expect(claim(binding, "Blue_002")).rejects.toThrow();
  await expect(claim(next.binding, ebaySku(f.listing.id))).rejects.toThrow();
  const history = await f.pool.query("SELECT sku FROM ebay_inventory_resources WHERE owner_id=$1", [f.owner]);
  expect(history.rows).toEqual([{ sku: "Blue_001" }]);
  await expect(claim(next.binding, "Blue_002")).resolves.toMatchObject({ revision: 0 });
});

const checked = { exclusive: true, checkedItem: true };
const listingsWindow = (sku?: string) => {
  const count = sku ? 1 : 0;
  return { status: 200, mime: "application/xml", bytes: Buffer.from(
    `<GetSellerListResponse xmlns="urn:ebay:apis:eBLBaseComponents"><Ack>Success</Ack><HasMoreItems>false</HasMoreItems>` +
    `<ReturnedItemCountActual>${count}</ReturnedItemCountActual><PaginationResult><TotalNumberOfEntries>${count}</TotalNumberOfEntries>` +
    `<TotalNumberOfPages>${count}</TotalNumberOfPages></PaginationResult>` +
    (sku ? `<ItemArray><Item><ItemID>123</ItemID><SKU>${sku}</SKU></Item></ItemArray>` : "") + "</GetSellerListResponse>") };
};

async function attestedFixture() {
  const f = await inventoryReview();
  const provider = {
    ...f.provider,
    listInventory: vi.fn(async () => json({ total: 2, size: 1, inventoryItems: f.items })),
    readAllOffers: vi.fn(async () => json({ total: 0, size: 0, offers: [] })),
    readListingWindow: vi.fn(async () => listingsWindow()),
  };
  const restart = (expectedPrior = 0) => attestedSellerWorkflow(f.store, provider, f.session, { ...f.pin, expectedPrior });
  const flow = restart();
  const choose = async (id = f.listing.id, current = flow) => {
    const choices = await current.inspect(id);
    if (choices?.action !== "choose") throw Error();
    const option = choices.options[choices.options.length - 1];
    const review = await current.select(choices, option.id);
    if (!review?.itemCheck?.includes(option.sku)) throw Error();
    return review;
  };
  const intents = async () => (await f.pool.query(
    "SELECT intent_at IS NOT NULL AS sent FROM ebay_inventory_attempts WHERE owner_id=$1 ORDER BY ordinal", [f.owner])).rows;
  return { ...f, flow, provider, restart, choose, intents };
}

describe("attested seller with bounded competition evidence", () => {
  it("requires both checks, rejects the old command, saves once and recovers only the exact ID", async () => {
    const f = await attestedFixture(), id = f.listing.id;
    const run = singleSellerReview(f.flow);
    const pick = async () => {
      const page = await run(id, { action: "inspect" });
      if (page.action !== "choose") throw Error();
      const review = await run(id, { action: "choose", ticket: page.ticket, option: page.options[1].id });
      if (review.action !== "create") throw Error();
      expect(review.itemCheck).toContain("Blue_002");
      return review.ticket;
    };
    expect(await run(id, { action: "create", ticket: await pick(), exclusive: true })).toEqual({ action: "done", outcome: "blocked" });
    const ticket = await pick();
    for (const fields of [{ exclusive: true }, { checkedItem: true }, { ...checked, sku: "Blue_001" }]) {
      expect(await run(id, { action: "attest", ticket, ...fields })).toMatchObject({ outcome: "blocked" });
    }
    expect(await f.intents()).toEqual([]);
    const submit = { action: "attest", ticket, ...checked };
    expect(await run(id, submit)).toMatchObject({ outcome: "reference-saved" });
    expect(await run(id, submit)).toMatchObject({ outcome: "blocked" });
    expect(await f.intents()).toEqual([{ sent: true }]);
    expect(f.provider.inspectCompetition).not.toHaveBeenCalled();
    expect(f.provider.createUnpublished).toHaveBeenCalledTimes(1);
    expect(f.provider.createUnpublished.mock.calls[0][1].sku).toBe("Blue_002");
    expect(await f.start().inspect(id)).toBeNull();
    await f.login();
    const recovery = f.restart(), verify = await recovery.inspect(id);
    if (verify?.action !== "verify") throw Error();
    expect((await recovery.confirm(verify)).state).toBe("observed-unpublished");
    expect(f.provider.readOffer).toHaveBeenCalledWith(expect.anything(), "100", expect.any(AbortSignal));
    expect(f.provider.readAllOffers).toHaveBeenCalledTimes(1);
    const other = await f.listings.create(f.owner, listingFixture());
    expect(await recovery.inspect(other.id)).toBeNull();
    const next = f.restart(1);
    const review = await f.choose(other.id, next);
    expect(review.sku).toBe("Blue_001");
    expect((await next.confirm(review, undefined, checked)).state).toBe("reference-saved");
  });

  it.each(["partial", "alias", "catalog", "allocation", "group", "offer", "404", "warning", "hit",
    "ambiguous", "cancel", "session", "grant"])("blocks before intent for %s", async kind => {
    const f = await attestedFixture(), review = await f.choose();
    const controller = new AbortController(), row = f.items[1];
    if (kind === "partial") f.provider.listInventory.mockResolvedValueOnce(json({ total: 3, inventoryItems: f.items }));
    if (kind === "alias") f.provider.listInventory.mockResolvedValueOnce(json({ total: 2, inventoryItems: [row, { ...row, sku: "blue_002" }] }));
    if (kind === "catalog") f.provider.listInventory.mockResolvedValueOnce(json({ total: 1, inventoryItems: [{ ...row, locale: "en_US" }] }));
    if (kind === "allocation") f.provider.readItem.mockResolvedValueOnce(json({ ...row, availability: { shipToLocationAvailability: { quantity: 1 } } }));
    if (kind === "group") f.provider.readItem.mockResolvedValueOnce(json({ ...row, groupIds: ["example"] }));
    if (kind === "offer") f.provider.readAllOffers.mockResolvedValueOnce(json({ total: 1, offers: [{ ...f.offer, sku: row.sku }] }));
    if (kind === "404") f.provider.readAllOffers.mockResolvedValueOnce(json({ errors: [{ errorId: 25713 }] }, 404));
    if (kind === "warning") f.provider.readAllOffers.mockResolvedValueOnce(json({ total: 0, offers: [], warnings: [{}] }));
    if (kind === "hit" || kind === "ambiguous") f.provider.readListingWindow.mockResolvedValueOnce(
      listingsWindow(kind === "hit" ? row.sku : row.sku.toLowerCase()));
    if (["cancel", "session", "grant"].includes(kind)) f.provider.readAllOffers.mockImplementationOnce(async () => {
      if (kind === "cancel") controller.abort();
      if (kind === "session") await f.login();
      if (kind === "grant") await f.db.update(schema.ebayConnections).set({ scopes: [...EBAY_SCOPES] }).where(eq(schema.ebayConnections.ownerId, f.owner));
      return json({ total: 0, offers: [] });
    });
    expect((await f.flow.confirm(review, controller.signal, checked)).state).toBe("needs-review");
    expect(await f.intents()).toEqual([{ sent: false }]);
    expect(f.provider.createUnpublished).not.toHaveBeenCalled();
    if (!["hit", "ambiguous"].includes(kind)) expect(f.provider.readListingWindow).not.toHaveBeenCalled();
  });

  it("refuses stale history, an unpinned seller, copied choices and missing checks", async () => {
    const f = await attestedFixture();
    const id = f.listing.id;
    expect(await f.restart(1).inspect(id)).toBeNull();
    for (const pin of [{ sellerKey: inventoryDigest("other") }, { ownerId: randomUUID() }]) {
      expect(await attestedSellerWorkflow(f.store, f.provider, f.session, { ...f.pin, expectedPrior: 0, ...pin }).inspect(id)).toBeNull();
    }
    expect(f.provider.listInventory).not.toHaveBeenCalled();
    const review = await f.choose();
    expect((await f.flow.confirm({ ...review }, undefined, checked)).state).toBe("blocked");
    expect((await f.flow.confirm(review, undefined, { exclusive: true })).state).toBe("blocked");
    expect((await f.flow.confirm(review, undefined, checked)).state).toBe("blocked");
    expect(await f.intents()).toEqual([]);
  });

  it("allows one local winner, without claiming to prevent an external draft", async () => {
    const f = await attestedFixture();
    const one = await f.choose(), two = await f.choose();
    const remote: string[] = [];
    f.provider.createUnpublished.mockImplementationOnce(async () => {
      remote.push("external draft created after search", "local draft");
      return json({ offerId: "789" }, 201);
    });
    const results = await Promise.all([one, two].map(review => f.flow.confirm(review, undefined, checked)));
    expect(results.filter(r => r.state === "reference-saved")).toHaveLength(1);
    expect(await f.intents()).toEqual([{ sent: true }]);
    expect(remote).toHaveLength(2);
  });

  it.each(["lost reply", "failed save"])("preserves uncertainty after %s across restart", async kind => {
    const f = await attestedFixture();
    if (kind === "lost reply") f.provider.createUnpublished.mockRejectedValueOnce(Error());
    else vi.spyOn(f.store.inventory, "acknowledge").mockRejectedValueOnce(Error());
    expect((await f.flow.confirm(await f.choose(), undefined, checked)).state).toBe("needs-review");
    expect(await f.intents()).toEqual([{ sent: true }]);
    expect(await f.restart().inspect(f.listing.id)).toBeNull();
    expect(f.provider.createUnpublished).toHaveBeenCalledTimes(1);
    expect(f.provider.readOffer).not.toHaveBeenCalled();
  });
});
