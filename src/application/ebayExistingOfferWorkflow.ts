import { randomUUID } from "node:crypto";
import { sameInventoryBinding } from "./ebayInventoryDecisions";
import { inventoryDigest, type InventoryClaim, type InventoryClaimInput, type InventoryEvidence } from "./ebayInventoryPersistence";
import { checkExistingItem, checkNoOffers, checkRegistration, checkPrograms, createdReference, linkedRevision, noOfferMedia, offerDigest,
  verifySavedOffer, type ExistingItemOffers, type Guard, type OfferStore, type OfferActor, type OfferSnapshot } from "./ebayExistingOffer";

type Review = Readonly<{ action: "create" | "verify"; title: string; sku: string; expiresAt: string }>;
type Pending = { sessionId: string; snapshot: OfferSnapshot; revision: string; digest: string; deadline: number };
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
  session: () => Promise<OfferActor | null>) {
  const pending = new WeakMap<Review, Pending>();

  async function prepare(listingId: string): Promise<Review | null> {
    try {
      const actor = await session();
      if (!actor) return null;
      const initial = await store.snapshot(actor, listingId);
      const revision = linkedRevision(initial, await provider.managedLink(Object.freeze({ ...initial.binding })));
      const snapshot = await store.snapshot(actor, listingId);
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

  async function confirm(review: Review, cancellation?: AbortSignal) {
    const entry = pending.get(review);
    pending.delete(review);
    if (!entry || active >= 2 || cancellation?.aborted) return result("blocked");
    const { snapshot, revision, digest, sessionId } = entry;
    const { binding, plan, savedId } = snapshot;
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
      const next = await store.snapshot(actor, listingId, guard);
      if (!sameInventoryBinding(next.binding, binding) || next.savedId !== savedId ||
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
      if (linkedRevision(snapshot, await provider.managedLink(target)) !== revision) throw Error();
      await current();
      const input: InventoryClaimInput = {
        ownerId: binding.ownerId, listingId, listingVersion: binding.listingVersion,
        connectionId: binding.connectionId, connectionVersion: binding.connectionVersion,
        configHash: binding.configHash, grantHash: binding.grantHash, sessionId,
        actionHash: inventoryDigest(randomUUID()), operation: savedId ? "inspect" : "initial-stage",
      };
      claim = await store.inventory.claim(input);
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
      await current(guard);
      checkExistingItem(plan, await provider.readItem(target, plan.item.sku, signal));
      await current(guard);
      checkNoOffers(await provider.readAllOffers(target, plan.item.sku, signal));
      check(started, snapshot.until);
      if (linkedRevision(snapshot, await provider.managedLink(target)) !== revision) throw Error();
      await current(guard);
      claim = await store.inventory.recordIntent(claim, { payloadDigest: digest, mediaManifestDigest: noOfferMedia }, input);
      // Last locked check after the committed one-use intent. No provider await
      // between this check and dispatch. An external race still requires CAS.
      const final = await current({ claim, phase: "fenced", digest });
      check(final.now, final.until);
      started = final.now;
      const reply = await provider.createIfUnchanged(target, revision, Object.freeze({ ...plan.offer }), signal);
      const id = createdReference(reply);
      // Preserve a valid 201 even after cancellation. It permits no new POST.
      recording = true;
      const ack = await store.inventory.acknowledge(claim, evidence(started, await store.time(), "acknowledgement", id, digest));
      if (ack.late) return result("needs-review");
      const actor = await session();
      if (actor?.owner !== binding.ownerId || actor.sessionId !== sessionId) return result("needs-review");
      const saved = await store.snapshot(actor, listingId);
      check(saved.now, Math.min(saved.until, final.until));
      if (!sameInventoryBinding(saved.binding, binding) || saved.savedId !== id || saved.intent !== digest ||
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
  return { prepare, confirm };
}
