"use server";

import { revalidatePath } from "next/cache";
import { ZodError, z } from "zod";
import { listingService } from "../../application/server";
import { ListingConflictError, ListingUnavailableError } from "../../application/listingRepository";
import { requireUser } from "../../auth/session";

async function perform<T>(operation: (ownerId: string) => Promise<T>, editedId?: string, originalSession?: string) {
  // Outside the error handler: Next redirects must propagate, not become save errors.
  const user = originalSession === undefined ? await requireUser() : await requireUser({ photoContext: true });
  if (originalSession !== undefined && (!("photoContext" in user) || user.photoContext !== originalSession)) {
    return { ok: false as const, signInChanged: true, error:
      "Your sign-in changed. Nothing was saved. Return to the original session or start over from a backup." };
  }
  try {
    const data = await operation(user.id);
    revalidatePath("/listings", "layout");
    return { ok: true as const, data };
  } catch (error) {
    if (error instanceof ZodError) return { ok: false as const, error: "Invalid listing data. Check required fields, amounts, and image metadata." };
    if (error instanceof ListingConflictError) {
      if (!editedId) return { ok: false as const, error: "This listing changed. Reload and review it before continuing." };
      const latest = await listingService().getListing(user.id, editedId).catch(() => null);
      return { ok: false as const, error: latest ? "A newer copy is available." :
        "This listing is no longer available for editing. Your edits are still here.", latest };
    }
    if (error instanceof ListingUnavailableError) return { ok: false as const, error: error.message };
    // Do not expose database URLs, SQL, or submitted personal details to clients/logs.
    return { ok: false as const, error: "The listing could not be saved. Check the database connection and try again." };
  }
}

export async function createListingAction(input: unknown, originalSession?: string) {
  return perform(ownerId => listingService().createListing(ownerId, input), undefined, originalSession);
}
export async function updateListingAction(id: string, input: unknown, expectedUpdatedAt: string) {
  return perform(ownerId => listingService().updateListing(ownerId, id, input, expectedUpdatedAt), id);
}
export async function setManualPostAction(id: string, site: string, posted: boolean, version: string) {
  return perform(ownerId => listingService().setManualPost(ownerId, id, site, posted, version));
}
export async function changeListingStatusAction(id: string, status: string, version: string) {
  return perform(ownerId => listingService().changeStatus(ownerId, id, status, version));
}
export async function deleteListingAction(id: string, version: string) {
  // Never allow an omitted or malformed browser version to request unconditional deletion.
  return perform(ownerId => listingService().deleteListing(ownerId, id, z.iso.datetime().parse(version)));
}
export async function importListingsAction(input: unknown) {
  return perform(ownerId => listingService().importListings(ownerId, input));
}
