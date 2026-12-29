import { setManualPostAction, createListingAction, updateListingAction, deleteListingAction, importListingsAction } from "./actions";
import { ListingConflictError } from "../../application/listingRepository";
import { listingFixture } from "../../test/fixtures";

const { requireUser, note, create, update, remove, get, importBatch } = vi.hoisted(() => ({ requireUser: vi.fn(), note: vi.fn(), create: vi.fn(), update: vi.fn(), remove: vi.fn(), get: vi.fn(), importBatch: vi.fn() }));
vi.mock("../../auth/session", () => ({ requireUser }));
vi.mock("next/cache", () => ({ revalidatePath: vi.fn() }));
vi.mock("../../application/server", () => ({ listingService: () => ({ setManualPost: note, createListing: create, updateListing: update, deleteListing: remove, getListing: get, importListings: importBatch }) }));
beforeEach(() => { vi.resetAllMocks(); });

it("denies every unauthenticated mutation before reaching the service", async () => {
  requireUser.mockRejectedValue(new Error("redirect:/sign-in"));
  const listing = listingFixture();
  for (const action of [() => setManualPostAction(listing.id, "offerup", true, listing.updatedAt), () => createListingAction(listing), () => updateListingAction(listing.id, listing, listing.updatedAt), () => deleteListingAction(listing.id, listing.updatedAt), () => importListingsAction([listing])]) {
    await expect(action()).rejects.toThrow("redirect:/sign-in");
  }
  for (const fn of [note, create, update, remove, get, importBatch]) expect(fn).not.toHaveBeenCalled();
});

it("uses only server-derived user identity for every mutation and returns generic failures", async () => {
  requireUser.mockResolvedValue({ id: "session-user", name: "User" });
  const listing = { ...listingFixture(), ownerId: "attacker-supplied" };
  await setManualPostAction(listing.id, "offerup", true, listing.updatedAt);
  expect(note).toHaveBeenCalledWith("session-user", listing.id, "offerup", true, listing.updatedAt);
  await createListingAction(listing);
  await updateListingAction(listing.id, listing, listing.updatedAt);
  await deleteListingAction(listing.id, listing.updatedAt);
  await importListingsAction([listing]);
  expect(create).toHaveBeenCalledWith("session-user", listing);
  expect(update).toHaveBeenCalledWith("session-user", listing.id, listing, listing.updatedAt);
  expect(remove).toHaveBeenCalledWith("session-user", listing.id, listing.updatedAt);
  expect(importBatch).toHaveBeenCalledWith("session-user", [listing]);
  create.mockRejectedValue(new Error("private SQL/connection details"));
  const result = await createListingAction(listing);
  expect(result.ok).toBe(false);
  expect(JSON.stringify(result)).not.toContain("private SQL");
});

it.each([undefined, null, "", "not-a-version"])("rejects a missing or malformed delete version %s", async version => {
  requireUser.mockResolvedValue({ id: "session-user" });
  expect(await deleteListingAction("listing", version as string)).toMatchObject({ ok: false });
  expect(remove).not.toHaveBeenCalled();
});

it("compares against only the signed owner's latest copy and never rewrites a conflict", async () => {
  const listing = listingFixture();
  requireUser.mockResolvedValue({ id: "session-user" });
  update.mockRejectedValue(new ListingConflictError());
  get.mockResolvedValueOnce(listing).mockResolvedValueOnce(null).mockRejectedValueOnce(new Error("private data"));
  for (const latest of [listing, null, null]) {
    const result = await updateListingAction(listing.id, {}, listing.updatedAt);
    expect(result).toMatchObject({ ok: false, latest });
    expect(JSON.stringify(result)).not.toContain("private data");
    expect(get).toHaveBeenLastCalledWith("session-user", listing.id);
  }
  expect(update).toHaveBeenCalledTimes(3);
});

it("never creates a listing from a different phone import session", async () => {
  const listing = listingFixture();
  const marker = "b".repeat(64);
  requireUser.mockResolvedValue({ id: "owner", photoContext: marker });
  for (const wrong of ["", "a".repeat(64)]) {
    expect(await createListingAction(listing, wrong)).toMatchObject({ ok: false, signInChanged: true });
  }
  expect(create).not.toHaveBeenCalled();
  expect(await createListingAction(listing, marker)).toMatchObject({ ok: true });
  expect(create).toHaveBeenCalledExactlyOnceWith("owner", listing);
});
