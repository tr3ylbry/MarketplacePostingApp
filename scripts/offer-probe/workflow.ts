import { randomBytes } from "node:crypto";
import type { EbayConfig } from "../../src/application/ebayConnection";
import { inventoryDigest } from "../../src/application/ebayInventoryPersistence";
import { accept, requestFor, scopes, slots, type SellerPins } from "./contract";
import { journal, type Actor, type Context } from "./journal";
import type { Observation, Send } from "./transport";

type Phase = "ready" | "starting" | "consent" | "checking" | "armed" | "running" | "observed" | "stopped";
type Entry = Observation & { slot: number; committed: boolean | "unknown"; accepted: boolean; recorded: boolean };
export type Settings = Pick<Context, "database" | "expires" | "githubPin" | "listing" | "plan"> &
  SellerPins & { seal: string; config: EbayConfig };

export function offerProbe(db: Parameters<typeof journal>[0], settings: Settings, send: Send, verifySource: () => void) {
  const { config, sellerPin, stablePin } = settings;
  const pins = { sellerPin, stablePin };
  const ctx: Context = { ...settings, binding: inventoryDigest(JSON.stringify([
    settings.seal, config.fingerprint, sellerPin, stablePin, scopes, settings.plan,
  ])) };
  const ledger = journal(db, ctx);
  const entries: Entry[] = [];
  let phase: Phase = "ready";
  let owner: Actor | undefined;
  let state = "";
  let expiry: ReturnType<typeof setTimeout> | undefined;
  let until = 0;
  let monotonic = 0;
  const stop = new AbortController();
  function halt() {
    if (phase !== "observed") phase = "stopped";
    state = "";
    clearTimeout(expiry);
    stop.abort();
    ctx.grant = undefined;
  }
  function valid(actor: Actor, signal: AbortSignal) {
    const now = Date.now();
    return !stop.signal.aborted && !signal.aborted && now < until && performance.now() < monotonic &&
      now < settings.expires && now < Date.parse(actor.expiresAt) && now < (ctx.grant?.expires ?? Infinity) &&
      owner?.id === actor.id && owner.ownerId === actor.ownerId && owner.expiresAt === actor.expiresAt;
  }
  const report = () => ({ phase, associated: false, publishedByOperator: false, retryAllowed: false,
    entries: entries.map(e => ({ ...e })) });

  async function start(actor: Actor, signal: AbortSignal) {
    if (phase !== "ready") return null;
    phase = "starting";
    try {
      verifySource();
      owner = { ...actor };
      until = Date.now() + 600000;
      monotonic = performance.now() + 600000;
      if (!valid(actor, signal)) throw Error();
      await ledger.begin(actor);
      if (!valid(actor, signal)) throw Error();
      state = randomBytes(32).toString("base64url");
      const url = new URL("https://auth.sandbox.ebay.com/oauth2/authorize");
      url.search = new URLSearchParams({ response_type: "code", client_id: config.clientId,
        redirect_uri: config.ruName, scope: scopes.join(" "), state }).toString();
      phase = "consent";
      return url.toString();
    } catch { halt(); return null; }
  }

  async function execute(actor: Actor, outer: AbortSignal, end: number, code = "") {
    while (entries.length < end) {
      const slot = entries.length + 1;
      const key = slots[slot-1];
      verifySource();
      if (!valid(actor, outer)) throw Error();
      const call = requestFor(key, config, ctx.plan, code, ctx.grant, ctx.reference);
      const binding = inventoryDigest(JSON.stringify([ctx.binding, slot, call.method, call.path,
        slot >= 6 ? call.body : null, ctx.seller, ctx.grant?.grantHash]));
      const entry: Entry = { slot, committed: "unknown", dispatch: "not-started", status: null,
        accepted: false, settled: false, recorded: false };
      entries.push(entry);
      await ledger.reserve(actor, slot, binding);
      entry.committed = true;
      const started = Date.now();
      const span = Math.max(1, Math.ceil(Math.min(15000, until - started, monotonic - performance.now())));
      const signal = AbortSignal.any([stop.signal, outer, AbortSignal.timeout(span)]);
      let parsed = false;
      try {
        if (!valid(actor, signal) || (slot === 6 && (!ctx.grant || ctx.grant.expires - started < 150000))) throw Error();
        // Await transport settlement even on cancellation. No lock across I/O.
        const reply = await send(call, signal, entry);
        if (!entry.settled || entry.dispatch !== "sent" || entry.status !== reply.status) throw Error();
        Object.assign(ctx, accept(key, reply, ctx.plan, started, pins, ctx.reference));
        parsed = true;
      } finally {
        const ok = () => parsed && valid(actor, signal) && Date.now() - started < span;
        const accepted = await ledger.settle(actor, slot, entry, ok);
        entry.recorded = true;
        entry.accepted = accepted && ok();
      }
      if (!entry.accepted) throw Error();
    }
  }

  async function callback(actor: Actor, incoming: unknown, code: unknown, signal: AbortSignal) {
    if (phase !== "consent") return;
    phase = "checking";
    try {
      if (!valid(actor, signal) || !state || state !== incoming || typeof code !== "string") throw Error();
      state = "";
      until = Date.now() + 120000;
      monotonic = performance.now() + 120000;
      expiry = setTimeout(halt, Math.min(120000, settings.expires - Date.now()));
      expiry.unref();
      await execute(actor, signal, 4, code);
      if (!valid(actor, signal)) throw Error();
      phase = "armed";
    } catch { halt(); }
  }

  async function confirm(actor: Actor, signal: AbortSignal) {
    if (phase !== "armed") return;
    phase = "running";
    try {
      await execute(actor, signal, 9);
      if (!valid(actor, signal) || entries.length !== 9 || !entries.every(e => e.accepted)) throw Error();
      clearTimeout(expiry);
      phase = "observed";
      ctx.grant = undefined;
    } catch { halt(); }
  }
  return { start, callback, confirm, halt, report };
}
