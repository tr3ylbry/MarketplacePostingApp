import { imagesFromNames } from "../../../domain/listingImage";
import { removeImageAction } from "../../../app/listings/imageActions";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ListingEditor } from "./ListingEditor";
import { listingFixture } from "../../../test/fixtures";

const { update, push, replace } = vi.hoisted(() => ({ update: vi.fn(), push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace, refresh: vi.fn() }) }));
vi.mock("../../../app/listings/actions", () => ({ updateListingAction: update, createListingAction: vi.fn(), deleteListingAction: vi.fn() }));
vi.mock("../../../app/listings/imageActions", () => ({ prepareImageAction: vi.fn(), finalizeImageAction: vi.fn(), removeImageAction: vi.fn(), reorderImagesAction: vi.fn() }));

beforeEach(() => vi.clearAllMocks());

it("blocks a repeated save while the first request is pending", async () => {
  const listing = listingFixture();
  let finish!: (result: { ok: true; data: typeof listing }) => void;
  update.mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  render(<ListingEditor initialListing={listing} />);
  fireEvent.change(screen.getByLabelText(/Title/), { target: { value: "Pending save fixture" } });
  const save = screen.getByRole("button", { name: "Save Changes" });
  fireEvent.click(save);
  expect(save).toBeDisabled(); expect(screen.getByText("Saving changes…")).toHaveAttribute("role", "status");
  fireEvent.click(save); expect(update).toHaveBeenCalledTimes(1);
  await act(async () => finish({ ok: true, data: { ...listing, title: "Pending save fixture" } }));
  expect(screen.getByText("Saved!")).toBeVisible();
});

it("lets an invalid save explain missing fields and focuses the error summary without saving", async () => {
  render(<ListingEditor initialListing={listingFixture()} />);
  fireEvent.change(screen.getByLabelText(/Title/), { target: { value: "Bad" } });
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  const summary = await screen.findByRole("alert", { name: "Complete These Fields" });
  expect(summary).toHaveTextContent("Title must be at least 4 characters.");
  expect(summary).toHaveFocus();
  expect(screen.getByLabelText(/Title/)).toHaveAttribute("aria-required", "true");
  expect(update).not.toHaveBeenCalled();
});

it("starts new contact fields blank rather than copying a developer's personal defaults", () => {
  render(<ListingEditor initialListing={null} />);
  const marketplace = screen.getByRole("button", { name: "Craigslist" });
  expect(marketplace).toHaveAttribute("aria-pressed", "false");
  fireEvent.click(marketplace);
  expect(marketplace).toHaveAttribute("aria-pressed", "true");
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  for (const label of [/City/, /Phone Number/, /Contact Name/, /^Street/, /Cross Street/]) expect(screen.getByLabelText(label)).toHaveValue("");
  fireEvent.click(screen.getByRole("button", { name: "Save Listing" }));
  expect(screen.getByRole("alert", { name: "Complete These Fields" })).toHaveFocus();
});

it("keeps edits and shows the server failure instead of claiming a successful save", async () => {
  update.mockResolvedValue({ ok: false, error: "The listing changed. Reload before saving." });
  render(<ListingEditor initialListing={listingFixture()} />);
  const title = screen.getByLabelText(/Title/);
  fireEvent.change(title, { target: { value: "Unsaved guitar edit" } });
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Reload before saving");
  expect(title).toHaveValue("Unsaved guitar edit");
  expect(screen.queryByText("Saved!")).not.toBeInTheDocument();
  expect(screen.getByRole("button", { name: "Save Changes" })).toBeEnabled();
  expect(push).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
  await waitFor(() => expect(screen.queryByText("Saving changes…")).not.toBeInTheDocument());
});

it("changes preview destinations only on save and keeps hidden marketplace fields", async () => {
  const listing = listingFixture({ selectedPlatforms: ["ebay"], marketplaceDetails: { ebayCategory: "Pedals" } });
  update.mockResolvedValueOnce({ ok: true, data: { ...listing, selectedPlatforms: ["reverb"] } });
  render(<ListingEditor initialListing={listing} />);
  const save = screen.getByRole("button", { name: "Save Changes" });
  fireEvent.click(screen.getByRole("checkbox", { name: "eBay" }));
  expect(screen.queryByRole("button", { name: "Continue" })).toBeNull();
  fireEvent.click(save);
  expect(await screen.findByRole("alert")).toHaveTextContent("Select at least one marketplace");
  fireEvent.click(screen.getByRole("checkbox", { name: "Reverb" }));
  expect(update).not.toHaveBeenCalled();
  fireEvent.click(save);
  expect(await screen.findByText("Saved!")).toBeVisible();
  expect(update).toHaveBeenCalledWith(listing.id, expect.objectContaining({
    selectedPlatforms: ["reverb"], category: listing.category, marketplaceDetails: expect.objectContaining({ ebayCategory: "Pedals" }),
  }), listing.updatedAt);
  expect(screen.getByRole("button", { name: "Continue" })).toBeEnabled();
});

it("never adopts a concurrent title edit's version on a photo change", async () => {
  const original = listingFixture();
  original.images = imagesFromNames(original.id, ["old.png"]);
  const newer = { ...original, title: "Other tab", images: [], updatedAt: "2031-01-01T00:00:00.000Z" };
  vi.mocked(removeImageAction).mockResolvedValueOnce({ ok: true, data: newer });
  render(<ListingEditor initialListing={original} />);
  fireEvent.change(screen.getByLabelText(/Title/), { target: { value: "My unsaved edit" } });
  fireEvent.click(await screen.findByRole("button", { name: "Remove old.png" }));
  expect(await screen.findByText(/Photo removed from this local listing/)).toBeVisible();
  expect(await screen.findByRole("heading", { name: "Review newer changes" })).toBeVisible();
  expect(update).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Keep editing without applying" }));
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  await waitFor(() => expect(screen.queryByText("Saving changes…")).not.toBeInTheDocument());
  expect(update).toHaveBeenCalledWith(original.id, expect.objectContaining({ title: "My unsaved edit" }), original.updatedAt);
});

it("requires a choice for conflicting fields and checks the reviewed version on the next save", async () => {
  const original = listingFixture();
  const latest = { ...original, title: "Other copy", updatedAt: "2031-01-01T00:00:00.000Z",
    marketplaceDetails: { ...original.marketplaceDetails, craigslistCity: "Other city" } };
  update.mockResolvedValueOnce({ ok: false, latest }).mockResolvedValueOnce({ ok: false, latest: null, error: "Listing unavailable" });
  render(<ListingEditor initialListing={original} />);
  const title = screen.getByLabelText(/Title/);
  fireEvent.change(title, { target: { value: "My unsaved title" } });
  const save = screen.getByRole("button", { name: "Save Changes" });
  fireEvent.click(save);
  expect(await screen.findByRole("heading", { name: "Review newer changes" })).toHaveFocus();
  const apply = screen.getByRole("button", { name: "Apply to editor" });
  expect(apply).toBeDisabled();
  fireEvent.click(screen.getByRole("radio", { name: /Latest saved · Other copy/ }));
  fireEvent.click(apply);
  expect(title).toHaveValue("Other copy");
  expect(title).toHaveFocus();
  expect(update).toHaveBeenCalledTimes(1);
  fireEvent.click(save);
  expect(await screen.findByRole("alert")).toHaveTextContent("Listing unavailable");
  expect(update).toHaveBeenLastCalledWith(original.id, expect.objectContaining({
    title: "Other copy", marketplaceDetails: expect.objectContaining({ craigslistCity: "Other city" }),
  }), latest.updatedAt);
  expect(replace).not.toHaveBeenCalled();
});
