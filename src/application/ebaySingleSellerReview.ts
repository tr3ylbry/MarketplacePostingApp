import "server-only";
import { randomUUID } from "node:crypto";
import { z } from "zod";
import type { singleSellerOfferWorkflow } from "./ebayExistingOfferWorkflow";

type Workflow = ReturnType<typeof singleSellerOfferWorkflow>;
type Candidate = NonNullable<Awaited<ReturnType<Workflow["inspect"]>>>;
type Approval = NonNullable<Awaited<ReturnType<Workflow["select"]>>>;
type Outcome = Awaited<ReturnType<Workflow["confirm"]>>["state"];
type Card = { ticket: string; title: string; sku: string; expiresAt: string };
export type SellerStep =
  | (Extract<Candidate, { action: "choose" }> & { ticket: string })
  | (Card & { action: "select" | "verify" })
  | (Card & { action: "create"; confirmation: string; itemCheck?: string })
  | { action: "done"; outcome: Outcome | "cancelled" };

const command = z.discriminatedUnion("action", [
  z.strictObject({ action: z.literal("inspect") }),
  z.strictObject({ action: z.literal("choose"), ticket: z.uuid(), option: z.uuid() }),
  z.strictObject({ action: z.enum(["select", "verify", "cancel"]), ticket: z.uuid() }),
  z.strictObject({ action: z.literal("attest"), ticket: z.uuid(), exclusive: z.literal(true), checkedItem: z.literal(true) }),
  z.strictObject({ action: z.literal("create"), ticket: z.uuid(), exclusive: z.literal(true) }),
]);
export type SellerCommand = z.infer<typeof command>;
const done = (outcome: Outcome | "cancelled"): SellerStep => ({ action: "done", outcome });

// One local server process. Never serialize workflow objects to the browser.
// The ticket only identifies a step. The workflow still authenticates each
// transition and owns all item, session, deadline and permanent intent checks.
export function singleSellerReview(workflow: Workflow) {
  const pending = new Map<string, { listingId: string; review: Candidate | Approval }>();
  const limit = 32;
  function show(listingId: string, review: Candidate | Approval | null): SellerStep {
    if (!review || pending.size >= limit || Date.now() >= Date.parse(review.expiresAt)) return done("blocked");
    const ticket = randomUUID();
    pending.set(ticket, { listingId, review });
    if (review.action === "choose") return { ...review, ticket };
    const card = { ticket, title: review.title, sku: review.sku, expiresAt: review.expiresAt };
    if (review.action === "create") return { ...card, action: "create", confirmation: review.confirmation, itemCheck: review.itemCheck };
    return { ...card, action: review.action };
  }

  return async (listingId: string, input: unknown): Promise<SellerStep> => {
    const parsed = command.safeParse(input);
    if (!parsed.success) return done("blocked");
    const request = parsed.data;
    for (const [key, { review }] of pending) {
      if (Date.now() >= Date.parse(review.expiresAt)) pending.delete(key);
    }
    if (request.action === "inspect") {
      if (pending.size >= limit) return done("blocked");
      return show(listingId, await workflow.inspect(listingId));
    }
    const entry = pending.get(request.ticket);
    if (!entry || entry.listingId !== listingId) return done("blocked");
    pending.delete(request.ticket);
    if (request.action === "cancel") return done("cancelled");
    const { review } = entry;
    if (request.action === "attest") {
      if (review.action !== "create" || !review.itemCheck) return done("blocked");
      return done((await workflow.confirm(review, undefined, {
        exclusive: request.exclusive, checkedItem: request.checkedItem,
      })).state);
    }
    if (request.action !== review.action) return done("blocked");
    if (review.action === "choose") {
      if (request.action !== "choose") return done("blocked");
      return show(listingId, await workflow.select(review, request.option));
    }
    if (review.action === "select") return show(listingId, await workflow.select(review));
    return done((await workflow.confirm(review)).state);
  };
}
