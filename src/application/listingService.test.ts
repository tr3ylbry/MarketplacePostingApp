import { createListingService } from "./listingService";
import { ListingConflictError, type ListingRepository } from "./listingRepository";
import { listingFixture } from "../test/fixtures";
const ownerId = "user-a";

function setup() {
  const repository: ListingRepository = {
    list: vi.fn().mockResolvedValue([]), listInventory: vi.fn(), getById: vi.fn().mockResolvedValue(null),
    create: vi.fn(async (_ownerId, value) => value), update: vi.fn(async (_ownerId, value) => value),
    setManualPost: vi.fn(), changeStatus: vi.fn(), delete: vi.fn().mockResolvedValue(undefined), importListings: vi.fn().mockResolvedValue({ imported: 1, skipped: 0 }),
  };
  return { repository, service: createListingService(repository) };
}
it("creates server-owned IDs, timestamps and status and discards injected publication state", async () => {
  const { repository, service } = setup();
  const input = listingFixture();
  const result = await service.createListing(ownerId, { ...input, ownerId: "user-b", id: "injected", status: "sold", createdAt: "2000-01-01T00:00:00.000Z", imageNames: ["front.jpg"] });
  expect(result.id).not.toBe("injected");
  expect(result.status).toBe("draft");
  expect(result.createdAt).not.toBe("2000-01-01T00:00:00.000Z");
  expect(result.images[0].listingId).toBe(result.id);
  expect(repository.create).toHaveBeenCalledOnce();
  expect(repository.create).toHaveBeenCalledWith(ownerId, result);
  expect(result).not.toHaveProperty("ownerId");
});
it("rejects invalid mutations and imports before repository access", async () => {
  const { repository, service } = setup();
  await expect(service.createListing(ownerId, { askingPrice: { amount: -1 } })).rejects.toThrow();
  await expect(service.importListings(ownerId, [{}])).rejects.toThrow();
  expect(repository.create).not.toHaveBeenCalled();
  expect(repository.importListings).not.toHaveBeenCalled();
});
it("rejects missing or stale edits", async () => {
  const { repository, service } = setup();
  const listing = listingFixture();
  await expect(service.updateListing(ownerId, listing.id, listing, listing.updatedAt)).rejects.toBeInstanceOf(ListingConflictError);
  vi.mocked(repository.getById).mockResolvedValue(listing);
  await expect(service.updateListing(ownerId, listing.id, listing, "2000-01-01T00:00:00.000Z")).rejects.toBeInstanceOf(ListingConflictError);
  expect(repository.update).not.toHaveBeenCalled();
});
it("passes validated reads, deletion and imports to the repository", async () => {
  const { repository, service } = setup();
  await service.listListings(ownerId); await service.getListing(ownerId, "item"); await service.deleteListing(ownerId, "item", "2026-01-01T00:00:00.000Z");
  expect(repository.list).toHaveBeenCalledOnce();
  expect(repository.getById).toHaveBeenCalledWith(ownerId, "item");
  expect(repository.delete).toHaveBeenCalledWith(ownerId, "item", "2026-01-01T00:00:00.000Z");
  expect(await service.importListings(ownerId, [listingFixture()])).toEqual({ imported: 1, skipped: 0 });
});
it("validates inventory input and passes only the authenticated owner and normalized title/page", async () => {
  const { repository, service } = setup();
  await service.listInventory(ownerId, { query: "  guitar  ", page: 2 });
  expect(repository.listInventory).toHaveBeenCalledWith(ownerId, { query: "guitar", page: 2 });
  for (const input of [{ query: "x".repeat(101) }, { page: 0 }, { query: "bad\u0000title" }, { ownerId: "user-b" }]) {
    expect(() => service.listInventory(ownerId, input)).toThrow();
  }
  expect(() => service.listInventory("", {})).toThrow();
  expect(repository.listInventory).toHaveBeenCalledTimes(1);
});
it("rejects missing and migration-holder identities before persistence", async () => {
  const { repository, service } = setup();
  for (const id of ["", "legacy-unclaimed"]) {
    await expect(service.createListing(id, listingFixture())).rejects.toThrow();
    expect(() => service.listListings(id)).toThrow();
  }
  expect(repository.create).not.toHaveBeenCalled();
  expect(repository.list).not.toHaveBeenCalled();
});

it("restricts local status updates to a validated version and known status", async () => {
  const { repository, service } = setup();
  const current = listingFixture();
  for (const bad of ["published", "SOLD", null, { status: "sold" }]) {
    await expect(service.changeStatus(ownerId, current.id, bad, current.updatedAt)).rejects.toThrow();
  }
  await expect(service.changeStatus(ownerId, current.id, "draft", "")).rejects.toThrow();
  expect(repository.changeStatus).not.toHaveBeenCalled();
  await service.changeStatus(ownerId, current.id, "sold", current.updatedAt);
  expect(repository.changeStatus).toHaveBeenCalledWith(ownerId, current.id, "sold", current.updatedAt);
  expect(repository.update).not.toHaveBeenCalled();
});

it("accepts only manual destinations, boolean choices and a checked version for posting notes", async () => {
  const { service, repository } = setup();
  const { id, updatedAt } = listingFixture();
  for (const site of ["ebay", "reverb", ["offerup"], null, "unknown"]) {
    await expect(service.setManualPost(ownerId, id, site, true, updatedAt)).rejects.toThrow();
  }
  await expect(service.setManualPost(ownerId, id, "offerup", "false", updatedAt)).rejects.toThrow();
  await expect(service.setManualPost(ownerId, id, "offerup", true, "")).rejects.toThrow();
  expect(repository.setManualPost).not.toHaveBeenCalled();
  await service.setManualPost(ownerId, id, "offerup", true, updatedAt);
  expect(repository.setManualPost).toHaveBeenCalledWith(ownerId, id, "offerup", true, updatedAt);
});

it("does not accept local note IDs as imported publication history", async () => {
  const { service, repository } = setup();
  const listing = listingFixture();
  listing.marketplaceListings = [{ id: "local-note-v1:imported", listingId: listing.id, marketplace: "offerup", status: "published" }];
  await expect(service.importListings(ownerId, [listing])).rejects.toThrow();
  expect(repository.importListings).not.toHaveBeenCalled();
});

it.each(["askingPrice", "shippingRate", "acquisitionCost"])("rejects fractional cents in %s before writing", async field => {
  const { repository, service } = setup();
  const listing = listingFixture();
  const input = { ...listing, [field]: { amount: 9.999, currency: "USD" } };
  await expect(service.createListing(ownerId, input)).rejects.toThrow();
  await expect(service.updateListing(ownerId, listing.id, input, listing.updatedAt)).rejects.toThrow();
  await expect(service.importListings(ownerId, [input])).rejects.toThrow();
  expect(repository.create).not.toHaveBeenCalled();
  expect(repository.getById).not.toHaveBeenCalled();
  expect(repository.update).not.toHaveBeenCalled();
  expect(repository.importListings).not.toHaveBeenCalled();
});

it("checks historical override prices and the whole batch before importing", async () => {
  const { service, repository } = setup();
  const listing = listingFixture();
  listing.marketplaceListings = [{ id: "legacy", listingId: listing.id, marketplace: "ebay", status: "draft",
    priceOverride: { amount: 0.001, currency: "USD" } }];
  await expect(service.importListings(ownerId, [listingFixture(), listing])).rejects.toThrow();
  expect(repository.importListings).not.toHaveBeenCalled();
});

it("keeps usable legacy IDs exact and refuses IDs that cannot be reopened", async () => {
  const { service, repository } = setup();
  const listing = listingFixture();
  for (const id of [" legacy", "legacy ", "x".repeat(201), ".", "..", "new", "a\u0000b", "a\uD800"]) {
    await expect(service.importListings(ownerId, [{ ...listing, id }])).rejects.toThrow();
  }
  expect(repository.importListings).not.toHaveBeenCalled();
  const valid = { ...listing, id: "🎸".repeat(100) };
  await service.importListings(ownerId, [valid]);
  expect(repository.importListings).toHaveBeenCalledWith(ownerId, [valid]);
});
