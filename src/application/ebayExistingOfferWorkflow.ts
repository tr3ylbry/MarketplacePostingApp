import { z } from "zod";
import { checkAttestedSelection, selectionOptions, type AttestedSellerOffers } from "./ebayOfferCompetition";
import { randomUUID } from "node:crypto";
import { sameInventoryBinding } from "./ebayInventoryDecisions";
import { ownerIdSchema } from "./owner";
import { inventoryDigest, inventoryHash, type InventoryClaim, type InventoryClaimInput, type InventoryEvidence } from "./ebayInventoryPersistence";
import { matchingItems, planForSku, checkExistingItem, checkNoOffers, checkRegistration, checkPrograms, createdReference, linkedRevision, noOfferMedia, offerDigest,
  verifySavedOffer, type ExistingItemOffers, type SingleSellerOffers, type Guard, type ItemLookup, type OfferStore, type OfferActor, type OfferSnapshot } from "./ebayExistingOffer";

type Review = Readonly<{ action: "create" | "verify"; title: string; sku: string; expiresAt: string }>;
type Selection = Readonly<{ action: "select"; title: string; sku: string; quantity: 1; expiresAt: string }>;
type Suggestions = Readonly<{ action: "choose"; title: string; expiresAt: string;
  options: readonly Readonly<{ id: string; sku: string }>[] }>;
type Policy = { kind: "managed"; provider: ExistingItemOffers } |
  { kind: "attested"; provider: AttestedSellerOffers; owner: string; seller: string; expectedPrior: number } |
  { kind: "exclusive"; provider: SingleSellerOffers; owner: string; seller: string };
type Session = () => Promise<OfferActor | null>;
type Pending = { sessionId: string; snapshot: OfferSnapshot; itemObservation?: string; revision: string; digest: string; deadline: number };
type State = "blocked" | "needs-review" | "reference-saved" | "observed-unpublished";
const result = (state: State) => ({
  state, ownership: "unproven", canReplace: false, canPublish: false, canDelete: false, canRetry: false,
} as const);
let active = 0;

function evidence(start: number, finish: number, kind: InventoryEvidence["kind"], id: string | null, digest: string): InventoryEvidence {
  return { version: "inventory-local-v1", kind, startedAt: new Date(start).toISOString(), finishedAt: new Date(finish).toISOString(), overflow: false,
    outcome: id ? "observed" : "uncertain", code: id ? "none" : "conflict",
    item: id ? "present" : "unknown", coverage: "incomplete",
    httpStatus: id ? (kind === "acknowledgement" ? 201 : 200) : null,
    related: id ? [{ kind: "offer", id }] : [], contentDigest: id ? digest : null };
}

// The server supplies the authenticated session and the only provider port.
// There is deliberately no item writer, replacement, publication or cleanup.
export function existingOfferWorkflow(store: OfferStore, provider: ExistingItemOffers,
  session: Session) {
  const workflow = offerWorkflow(store, { kind: "managed", provider }, session);
  return { prepare: workflow.prepare, confirm: workflow.confirm };
}

// Only the server composition may supply this independent, fixed pair. No
// environment switch or fallback from a failed managed-link check.
export function singleSellerOfferWorkflow(store: OfferStore, provider: SingleSellerOffers, session: Session,
  pin: Readonly<{ ownerId: string; sellerKey: string }>) {
  const workflow = offerWorkflow(store, { kind: "exclusive", provider,
    owner: ownerIdSchema.parse(pin.ownerId), seller: inventoryHash.parse(pin.sellerKey) }, session);
  return { inspect: workflow.inspect, select: workflow.select, confirm: workflow.confirm };
}

// Offline composition only. The prior count must come from a separate
// reconciliation, never from the current lookup or the browser.
export function attestedSellerWorkflow(store: OfferStore, provider: AttestedSellerOffers, session: Session,
  pin: Readonly<{ ownerId: string; sellerKey: string; expectedPrior: number }>) {
  const workflow = offerWorkflow(store, { kind: "attested", provider,
    owner: ownerIdSchema.parse(pin.ownerId), seller: inventoryHash.parse(pin.sellerKey),
    expectedPrior: z.int().nonnegative().parse(pin.expectedPrior) }, session);
  return { inspect: workflow.inspect, select: workflow.select, confirm: workflow.confirm };
}

const acknowledgements = z.strictObject({ exclusive: z.literal(true), checkedItem: z.literal(true) });

function offerWorkflow(store: OfferStore, policy: Policy, session: Session) {
  const { provider } = policy;
  const load = (actor: OfferActor, listingId: string, guard?: Guard, lookup?: ItemLookup) =>
    store.snapshot(actor, listingId, guard, policy.kind === "managed" ? "managed" : "exclusive", lookup);
  const choices = new WeakMap<Selection, Pending>();
  const catalogs = new WeakMap<Suggestions, { entry: Pending; matches: ReturnType<typeof matchingItems> }>();
  const pending = new WeakMap<Review, Pending>();

  async function prepare(listingId: string): Promise<Review | null> {
    try {
      const actor = await session();
      if (!actor) return null;
      if (policy.kind !== "managed") return null;
      const initial = await load(actor, listingId);
      const revision = linkedRevision(initial, await policy.provider.managedLink(Object.freeze({ ...initial.binding })));
      const snapshot = await load(actor, listingId);
      const digest = offerDigest(snapshot.plan, revision);
      if (!sameInventoryBinding(initial.binding, snapshot.binding) || initial.savedId !== snapshot.savedId ||
          (snapshot.savedId && snapshot.intent !== digest)) return null;
      const expires = Math.min(initial.until, snapshot.until, initial.now + 300_000);
      if (expires <= snapshot.now) return null;
      const review = Object.freeze({ action: snapshot.savedId ? "verify" : "create",
        title: snapshot.plan.item.fields.product.title, sku: snapshot.plan.item.sku, expiresAt: new Date(expires).toISOString() });
      pending.set(review, { sessionId: actor.sessionId, snapshot, revision, digest,
        deadline: performance.now() + (expires - snapshot.now) });
      return review;
    } catch { return null; }
  }

  // Recovery skips selection and permits only an explicit read of the saved
  // reference. The policy tag cannot collide with a managed revision (hex).
  async function inspect(listingId: string, cancellation?: AbortSignal): Promise<Selection | Suggestions | (Review & { action: "verify" }) | null> {
    if (policy.kind === "managed" || active >= 2 || cancellation?.aborted) return null;
    const timeout = AbortSignal.timeout(30_000);
    const signal = cancellation ? AbortSignal.any([cancellation, timeout]) : timeout;
    const start = performance.now();
    active++;
    try {
      const actor = await session();
      if (actor?.owner !== policy.owner) return null;
      const initial = await load(actor, listingId);
      const { binding, plan, savedId } = initial;
      const expires = Math.min(initial.until, initial.now + 300_000);
      const live = () => !signal.aborted && performance.now() < start + 30_000 && Date.now() < expires;
      if (binding.ownerId !== policy.owner || binding.sellerKey !== policy.seller ||
          binding.environment !== "sandbox" || binding.listingId !== listingId || !live()) return null;
      if (policy.kind === "attested" && initial.predecessors !== policy.expectedPrior) return null;
      const revision = policy.kind === "attested"
        ? "attested-item-v1:" + inventoryDigest(JSON.stringify([policy.owner, policy.seller, listingId, policy.expectedPrior]))
        : "exclusive-item-v1:" + inventoryDigest(JSON.stringify([policy.owner, policy.seller, listingId]));
      const digest = offerDigest(plan, revision);
      const target = Object.freeze({ ...binding });
      let candidates = null;
      if (!savedId && policy.kind === "attested") {
        candidates = selectionOptions(plan, await policy.provider.listInventory(target, signal));
      } else if (!savedId && policy.provider.listInventory) {
        candidates = matchingItems(plan, policy.seller, await policy.provider.listInventory(target, signal));
      }
      if (candidates?.length === 0) return null;
      const itemObservation = savedId || candidates ? undefined : checkExistingItem(plan,
        await provider.readItem(target, plan.item.sku, signal));
      const current = await session();
      if (!live() || current?.owner !== actor.owner || current.sessionId !== actor.sessionId) return null;
      const snapshot = await load(current, listingId, undefined,
        candidates ? { candidates: candidates.map(item => item.sku) } : undefined);
      const until = Math.min(expires, snapshot.until);
      if (!live() || Math.max(snapshot.now, Date.now()) >= until ||
          initial.predecessors !== snapshot.predecessors || !sameInventoryBinding(binding, snapshot.binding) || offerDigest(snapshot.plan, revision) !== digest ||
          savedId !== snapshot.savedId || (savedId && snapshot.intent !== digest)) return null;
      const details = { title: plan.item.fields.product.title, sku: plan.item.sku, expiresAt: new Date(until).toISOString() };
      const entry = { sessionId: actor.sessionId, snapshot, revision, digest, itemObservation,
        deadline: start + (until - initial.now) };
      if (savedId) {
        const verification = Object.freeze({ ...details, action: "verify" as const });
        pending.set(verification, entry);
        return verification;
      }
      if (candidates) {
        const matches = candidates.filter(item => !snapshot.unavailable.includes(item.sku.toLowerCase()));
        if (!matches.length) return null;
        const options = Object.freeze(matches.map(({ sku }) => Object.freeze({ id: randomUUID(), sku })));
        const catalog = Object.freeze({ action: "choose" as const, title: details.title, expiresAt: details.expiresAt, options });
        catalogs.set(catalog, { entry, matches });
        return catalog;
      }
      const choice = Object.freeze({ ...details, quantity: 1 as const, action: "select" as const });
      choices.set(choice, entry);
      return choice;
    } catch { return null; }
    finally { active--; }
  }

  // Resolve only one member of this server-issued list. Invalidate all
  // siblings together, even if the submitted option is invalid.
  function resolveChoice(choice: Selection | Suggestions, option?: string): Pending | undefined {
    if (choice.action === "select") {
      const entry = choices.get(choice);
      choices.delete(choice);
      return option === undefined ? entry : undefined;
    }
    const catalog = catalogs.get(choice);
    catalogs.delete(choice);
    if (!catalog) return;
    const match = catalog.matches[choice.options.findIndex(item => item.id === option)];
    if (!match) return;
    const { entry } = catalog;
    const plan = planForSku(entry.snapshot.plan, match.sku);
    return { ...entry, snapshot: { ...entry.snapshot, plan },
      itemObservation: match.digest, digest: offerDigest(plan, entry.revision) };
  }

  // Explicit selection is separate from accepting the residual race. Neither
  // the display data nor a copy of either object can authorize dispatch.
  async function select(choice: Selection | Suggestions, option?: string) {
    const entry = resolveChoice(choice, option);
    if (!entry || !entry.itemObservation || entry.snapshot.savedId) return null;
    try {
      const { binding } = entry.snapshot;
      const actor = await session();
      if (actor?.owner !== binding.ownerId || actor.sessionId !== entry.sessionId) return null;
      const sku = entry.snapshot.plan.item.sku;
      const next = await load(actor, binding.listingId, undefined, { sku });
      const until = Math.min(next.until, Date.parse(choice.expiresAt));
      if (next.predecessors !== entry.snapshot.predecessors || !sameInventoryBinding(binding, next.binding) || next.savedId ||
          offerDigest(next.plan, entry.revision) !== entry.digest || performance.now() >= entry.deadline ||
          Math.max(Date.now(), next.now) >= until) return null;
      const review = Object.freeze({ title: choice.title, sku, quantity: 1 as const, action: "create" as const,
        expiresAt: new Date(until).toISOString(),
        ...(policy.kind === "attested" ? {
          itemCheck: `I checked SKU ${sku} across my listings, offers and groups. None compete. The automatic search covers only a limited window.`,
        } : {}),
        confirmation: policy.kind === "attested"
          ? "No other person or app is using this seller. I accept the risk of a duplicate or leftover unpublished draft."
          : "I have exclusive use of this seller. Create one unpublished US fixed-price offer for this item. Another client could still change it or create a duplicate. A draft may remain." });
      pending.set(review, entry);
      return review;
    } catch { return null; }
  }

  async function confirm(review: Review, cancellation?: AbortSignal, consent?: unknown) {
    const entry = pending.get(review);
    pending.delete(review);
    if (!entry || active >= 2 || cancellation?.aborted) return result("blocked");
    const { snapshot, revision, digest, sessionId } = entry;
    const { binding, plan, savedId } = snapshot;
    if (policy.kind === "attested" && !savedId && !acknowledgements.safeParse(consent).success) return result("blocked");
    const { listingId } = binding;
    const target = Object.freeze({ ...binding });
    const until = Date.parse(review.expiresAt);
    const end = Math.min(entry.deadline, performance.now() + 30_000);
    const timeout = AbortSignal.timeout(Math.max(0, Math.floor(end - performance.now())));
    const signal = cancellation ? AbortSignal.any([cancellation, timeout]) : timeout;
    const check = (dbNow: number, expiry: number) => {
      if (signal.aborted || performance.now() >= end || Math.max(dbNow, Date.now()) >= Math.min(until, expiry)) throw Error();
    };
    async function current(guard?: Guard) {
      const actor = await session();
      if (!actor || actor.owner !== binding.ownerId || actor.sessionId !== sessionId) throw Error();
      const next = await load(actor, listingId, guard, policy.kind !== "managed" ? { sku: plan.item.sku } : undefined);
      if (next.predecessors !== snapshot.predecessors || !sameInventoryBinding(next.binding, binding) || next.savedId !== savedId ||
          offerDigest(next.plan, revision) !== digest || (savedId && next.intent !== digest)) throw Error();
      check(next.now, next.until);
      return next;
    }

    let started = snapshot.now;
    let claim: InventoryClaim | undefined;
    let recording = false;
    active++;
    try {
      await current();
      if (policy.kind === "managed") {
        if (linkedRevision(snapshot, await policy.provider.managedLink(target)) !== revision) throw Error();
        await current();
      }
      const input: InventoryClaimInput = {
        ownerId: binding.ownerId, listingId, listingVersion: binding.listingVersion,
        connectionId: binding.connectionId, connectionVersion: binding.connectionVersion,
        configHash: binding.configHash, grantHash: binding.grantHash, sessionId,
        actionHash: inventoryDigest(randomUUID()), operation: savedId ? "inspect" : "initial-stage",
      };
      if (policy.kind !== "managed" && (!savedId || snapshot.predecessors !== null)) {
        if (snapshot.predecessors === null) throw Error();
        claim = await store.inventory.claimOffer(input, snapshot.predecessors, plan.item.sku);
      } else {
        claim = await store.inventory.claim(input);
      }
      const guard = { claim, phase: "preparing", digest } as const;
      started = (await current(guard)).now;

      if (savedId) {
        const reply = await provider.readOffer(target, savedId, signal);
        if (!verifySavedOffer(plan, savedId, reply)) throw Error();
        const observed = await current(guard);
        recording = true;
        const ack = await store.inventory.acknowledge(claim, evidence(started, observed.now, "inspection", savedId, digest));
        if (ack.late) return result("needs-review");
        await current({ claim: { ...claim, revision: ack.revision }, phase: "verified", digest });
        return result("observed-unpublished");
      }

      checkRegistration(await provider.registration(target, signal));
      await current(guard);
      checkPrograms(await provider.programs(target, signal));
      if (policy.kind === "attested") {
        if (!entry.itemObservation) throw Error();
        await checkAttestedSelection(policy.provider, target, plan, entry.itemObservation, signal, async () => {
          await current(guard);
        });
      } else {
        await current(guard);
        const item = checkExistingItem(plan, await provider.readItem(target, plan.item.sku, signal));
        if (policy.kind === "exclusive" && item !== entry.itemObservation) throw Error();
        await current(guard);
        if (policy.kind === "managed") {
          checkNoOffers(await policy.provider.readAllOffers(target, plan.item.sku, signal));
          check(started, snapshot.until);
          if (linkedRevision(snapshot, await policy.provider.managedLink(target)) !== revision) throw Error();
        } else {
          const competition = await policy.provider.inspectCompetition(target, plan.item.sku, signal);
          checkNoOffers(competition.offers);
          if (competition.groups !== "none" || competition.listings !== "none") throw Error();
        }
      }
      await current(guard);
      claim = await store.inventory.recordIntent(claim, { payloadDigest: digest, mediaManifestDigest: noOfferMedia }, input);
      // Last locked check after the committed one-use intent. No provider await
      // between this check and dispatch. Only the managed path has atomic protection.
      const final = await current({ claim, phase: "fenced", digest });
      check(final.now, final.until);
      started = final.now;
      const offer = Object.freeze({ ...plan.offer });
      const reply = policy.kind === "managed"
        ? await policy.provider.createIfUnchanged(target, revision, offer, signal)
        : await policy.provider.createUnpublished(target, offer, signal);
      const id = createdReference(reply);
      // Preserve a valid 201 even after cancellation. It permits no new POST.
      recording = true;
      const ack = await store.inventory.acknowledge(claim, evidence(started, await store.time(), "acknowledgement", id, digest));
      if (ack.late) return result("needs-review");
      const actor = await session();
      if (actor?.owner !== binding.ownerId || actor.sessionId !== sessionId) return result("needs-review");
      const saved = await load(actor, listingId);
      check(saved.now, Math.min(saved.until, final.until));
      if (saved.predecessors !== snapshot.predecessors || !sameInventoryBinding(saved.binding, binding) || saved.savedId !== id || saved.intent !== digest ||
          offerDigest(saved.plan, revision) !== digest) return result("needs-review");
      return result("reference-saved");
    } catch {
      if (claim && !recording) {
        try {
          await store.inventory.acknowledge(claim, evidence(started, await store.time(), "conflict", null, digest));
        } catch { /* Retain the original claim or fence. Never replay to fill a gap. */ }
      }
      return result(savedId || claim ? "needs-review" : "blocked");
    } finally { active--; }
  }
  return { prepare, inspect, select, confirm };
}
