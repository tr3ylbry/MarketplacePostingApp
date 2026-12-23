import { z } from "zod";
import { matchesUnpublishedOffer } from "../../application/ebayOfferReadback";
import { inventoryId } from "../../application/ebayInventoryPersistence";
import type { planUnpublishedOffer } from "../../application/ebayUnpublishedOffer";

type Plan = Extract<ReturnType<typeof planUnpublishedOffer>, { issue: null }>;

// The fake uses a UUID, not the operator's decimal reference. Preserve its
// separate HTTP status and pass every remaining response key to the same check.
const creation = z.strictObject({ status: z.literal(201), offerId: inventoryId });
function matches(plan: Plan, id: string, reply: unknown) {
  if (!reply || typeof reply !== "object" || Array.isArray(reply)) return false;
  const { status, offerStatus, ...fields } = reply as Record<string, unknown>;
  return status === 200 && matchesUnpublishedOffer(plan, id, { ...fields, status: offerStatus });
}

export function compareFakeUnpublishedOffer(plan: Plan, created: unknown, readback: unknown) {
  const id = creation.safeParse(created);
  const same = id.success && matches(plan, id.data.offerId, readback);
  return {
    simulation: true, ownership: "unproven", canPublish: false, canDelete: false, canRetry: false,
    state: same ? "observed-unpublished" : "needs-review",
    // Preserve a known create reference even when readback is lost or contradicts it.
    createdId: id.success ? id.data.offerId : null,
  } as const;
}
