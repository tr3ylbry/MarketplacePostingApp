import { Profiler } from "react";
import { imagesFromNames } from "../../../domain/listingImage";
import { createListingAction } from "../../../app/listings/actions";
import { removeImageAction } from "../../../app/listings/imageActions";
import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { ListingEditor } from "./ListingEditor";
import { listingFixture } from "../../../test/fixtures";

const { update, push, replace } = vi.hoisted(() => ({ update: vi.fn(), push: vi.fn(), replace: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push, replace, refresh: vi.fn() }) }));
vi.mock("../../../app/listings/actions", () => ({ updateListingAction: update, createListingAction: vi.fn(), deleteListingAction: vi.fn() }));
vi.mock("../../../app/listings/imageActions", () => ({ prepareImageAction: vi.fn(), finalizeImageAction: vi.fn(), removeImageAction: vi.fn(), reorderImagesAction: vi.fn() }));

// Discard unused once-only replies too, even if a previous assertion failed.
beforeEach(() => vi.resetAllMocks());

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
  update.mockResolvedValueOnce({ ok: false, error: "The listing changed. Reload before saving." });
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
  update.mockResolvedValueOnce({ ok: false, error: "The listing changed. Reload before saving." });
  const newer = { ...original, title: "Other tab", images: [], updatedAt: "2031-01-01T00:00:00.000Z" };
  vi.mocked(removeImageAction).mockResolvedValueOnce({ ok: true, data: newer });
  render(<ListingEditor initialListing={original} />);
  fireEvent.change(screen.getByLabelText(/Title/), { target: { value: "My unsaved edit" } });
  const confirm = vi.spyOn(window, "confirm").mockReturnValueOnce(true);
  fireEvent.click(await screen.findByRole("button", { name: "Remove old.png" }));
  confirm.mockRestore();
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
  const conflictFocus: boolean[] = [];
  render(<Profiler id="conflict" onRender={() => {
    const heading = screen.queryByText("Review newer changes");
    if (heading) conflictFocus.push(document.activeElement === heading);
  }}>
    <ListingEditor initialListing={original} />
  </Profiler>);
  const title = screen.getByLabelText(/Title/);
  fireEvent.change(title, { target: { value: "My unsaved title" } });
  const save = screen.getByRole("button", { name: "Save Changes" });
  fireEvent.click(save);
  expect(await screen.findByRole("heading", { name: "Review newer changes" })).toHaveFocus();
  expect(conflictFocus[0]).toBe(true);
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

it("keeps the decimal point while typing and sends exact cents without requiring blur", async () => {
  const listing = listingFixture();
  update.mockResolvedValueOnce({ ok: true, data: listing });
  render(<ListingEditor initialListing={listing} />);
  const price = screen.getByLabelText(/^Price/) as HTMLInputElement;
  fireEvent.change(price, { target: { value: "" } });
  for (const character of "19.95") {
    fireEvent.change(price, { target: { value: price.value + character } });
  }
  expect(price).toHaveValue("19.95");
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  await screen.findByText("Saved!");
  expect(update).toHaveBeenCalledWith(listing.id, expect.objectContaining({
    askingPrice: { amount: 19.95, currency: "USD" },
  }), listing.updatedAt);
});

it("keeps invalid amounts visible for repair and never silently alters the value", async () => {
  const listing = listingFixture();
  update.mockResolvedValueOnce({ ok: true, data: listing });
  render(<ListingEditor initialListing={listing} />);
  const price = screen.getByLabelText(/^Price/);
  const rate = screen.getByLabelText(/Shipping Rate/);
  const paid = screen.getByLabelText(/What You Paid/);
  for (const [field, value] of [[price, "1e3"], [rate, "-9.99"], [paid, "12.345"]] as const) {
    fireEvent.change(field, { target: { value } });
    fireEvent.blur(field);
  }
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  expect(update).not.toHaveBeenCalled();
  expect(price).toHaveValue("1e3");
  expect(rate).toHaveValue("-9.99");
  expect(paid).toHaveValue("12.345");
  const errors = screen.getByRole("alert", { name: "Complete These Fields" });
  expect(errors).toHaveFocus();
  for (const field of [price, rate, paid]) expect(field).toHaveAttribute("aria-invalid", "true");
  fireEvent.change(price, { target: { value: "$1,234.50" } });
  fireEvent.change(rate, { target: { value: "0" } });
  fireEvent.change(paid, { target: { value: ".50" } });
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  await screen.findByText("Saved!");
  expect(update).toHaveBeenCalledWith(listing.id, expect.objectContaining({
    askingPrice: { amount: 1234.5, currency: "USD" },
    acquisitionCost: { amount: 0.5, currency: "USD" },
    shippingRate: { amount: 0, currency: "USD" },
  }), listing.updatedAt);
});

it("recognizes equivalent USD drafts but requires a choice for different cents", async () => {
  const original = listingFixture();
  const latest = { ...original, updatedAt: "2031-01-01T00:00:00.000Z",
    askingPrice: { ...original.askingPrice, amount: 250.01 },
    shippingRate: { ...original.askingPrice, amount: 9 } };
  update.mockResolvedValueOnce({ ok: false, latest });
  render(<ListingEditor initialListing={original} />);
  fireEvent.change(screen.getByLabelText(/^Price/), { target: { value: "250.02" } });
  fireEvent.change(screen.getByLabelText(/Shipping Rate/), { target: { value: "$9.00" } });
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  await screen.findByRole("heading", { name: "Review newer changes" });
  expect(screen.getAllByRole("radio")).toHaveLength(2);
  const apply = screen.getByRole("button", { name: "Apply to editor" });
  expect(apply).toBeDisabled();
  fireEvent.click(screen.getByRole("radio", { name: /Latest saved · 250.01/ }));
  fireEvent.click(apply);
  expect(screen.getByLabelText(/^Price/)).toHaveValue("250.01");
  expect(screen.getByLabelText(/Shipping Rate/)).toHaveValue("9.00");
});

it("keeps a malformed hidden amount recoverable after deselecting Reverb", () => {
  render(<ListingEditor initialListing={listingFixture()} />);
  fireEvent.change(screen.getByLabelText(/What You Paid/), { target: { value: "12,34" } });
  const reverb = screen.getByRole("checkbox", { name: "Reverb" });
  fireEvent.click(reverb);
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  expect(screen.getByRole("alert")).toHaveTextContent("Select Reverb to correct it.");
  expect(update).not.toHaveBeenCalled();
  fireEvent.click(reverb);
  expect(screen.getByLabelText(/What You Paid/)).toHaveValue("12,34");
});

it("uses a single set of product fields and preserves long Unicode titles and video links", async () => {
  const listing = listingFixture({
    selectedPlatforms: ["ebay", "offerup", "craigslist", "reverb", "facebook-marketplace"],
    marketplaceDetails: {
      craigslistCity: "Phoenix", craigslistZipCode: "85001", craigslistContactName: "Example",
      craigslistPhoneNumber: "555 0101",
    },
  });
  const title = "Made in Japan – Fender '62 Jazz Bass • 青 🎵 with case";
  const videoUrl = "https://video.example.invalid/watch?v=synthetic-review";
  update.mockResolvedValueOnce({ ok: true, data: { ...listing, title } });
  render(<ListingEditor initialListing={listing} />);
  expect(screen.getAllByLabelText(/^Brand/)).toHaveLength(1);
  expect(screen.getAllByLabelText(/^Model/)).toHaveLength(1);
  expect(screen.getAllByLabelText(/^Type/)).toHaveLength(1);
  const titleField = screen.getByLabelText(/^Title/);
  expect(titleField).not.toHaveAttribute("maxlength");
  fireEvent.change(titleField, { target: { value: title } });
  fireEvent.click(screen.getByText(/Year, finish/));
  fireEvent.change(screen.getByLabelText("YouTube Link"), { target: { value: videoUrl } });
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  await screen.findByText("Saved!");
  expect(update).toHaveBeenCalledWith(listing.id, expect.objectContaining({
    title, attributes: expect.objectContaining({ videoUrl }),
  }), listing.updatedAt);
});

it("preserves long pasted values and lets the seller jump to an invalid collapsed field", () => {
  render(<ListingEditor initialListing={listingFixture()} />);
  const summary = screen.getByText(/Year, finish/);
  fireEvent.click(summary);
  const finish = screen.getByLabelText("Finish");
  const long = "Blue with pearlescent flakes and matching headstock";
  expect(finish).not.toHaveAttribute("maxlength");
  fireEvent.change(finish, { target: { value: long } });
  fireEvent.click(summary);
  expect(finish).not.toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  fireEvent.click(screen.getByRole("button", { name: "Finish must be 35 characters or fewer." }));
  expect(finish).toBeVisible();
  expect(finish).toHaveFocus();
  expect(finish).toHaveValue(long);
  expect(finish).toHaveAttribute("aria-invalid", "true");
  expect(finish).toHaveAccessibleDescription("Finish must be 35 characters or fewer.");
  fireEvent.change(finish, { target: { value: "Pearlescent blue" } });
  expect(finish).toHaveAttribute("aria-invalid", "false");
  expect(screen.queryByRole("alert")).toBeNull();
  expect(update).not.toHaveBeenCalled();
});

it("keeps imported attributes and distinct category without resubmitting photo names or unrelated fields", async () => {
  const long = "Guitar with several artist-designed pickups";
  const listing = listingFixture({ attributes: { type: "Instrument", brand: long }, selectedPlatforms: ["ebay"] });
  listing.images = imagesFromNames(listing.id, ["a".repeat(260)]);
  update.mockResolvedValueOnce({ ok: true, data: listing });
  render(<ListingEditor initialListing={listing} />);
  fireEvent.change(screen.getByLabelText(/^Type/), { target: { value: " Instrument " } });
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  await screen.findByText("Saved!");
  const payload = update.mock.calls[0][1];
  expect(payload).toMatchObject({ category: "Guitars", attributes: { type: "Instrument", brand: long } });
  expect(payload).not.toHaveProperty("imageNames");
  expect(payload.attributes).not.toHaveProperty("imageNames");
  expect(payload.attributes).not.toHaveProperty("description");
  expect(payload.marketplaceDetails).not.toHaveProperty("title");
});

it.each(["lost response", "unconfirmed result"])("retains a draft and blocks a duplicate create after %s", async kind => {
  const create = vi.mocked(createListingAction);
  if (kind === "lost response") create.mockRejectedValueOnce(new Error("private failure detail"));
  else create.mockResolvedValueOnce({ ok: false, error: "The listing could not be saved. Check the database connection and try again." });
  const alertFocus: boolean[] = [];
  render(<Profiler id="unconfirmed" onRender={() => {
    const error = screen.queryByRole("alert");
    if (error) alertFocus.push(document.activeElement === error);
  }}>
    <ListingEditor initialListing={null} />
  </Profiler>);
  fireEvent.click(screen.getByRole("button", { name: "eBay" }));
  fireEvent.click(screen.getByRole("button", { name: "Continue" }));
  const title = screen.getByLabelText(/^Title/);
  fireEvent.change(title, { target: { value: "Guitar and case" } });
  fireEvent.change(screen.getByLabelText(/^Description/), { target: { value: "Clean guitar with a matching case." } });
  fireEvent.change(screen.getByLabelText(/^Price/), { target: { value: "100" } });
  const save = screen.getByRole("button", { name: "Save Listing" });
  fireEvent.click(save);
  const error = await screen.findByRole("alert");
  expect(error).toHaveFocus();
  expect(alertFocus[0]).toBe(true);
  expect(error).toHaveTextContent("Saving again could create a duplicate");
  expect(error).not.toHaveTextContent(/private failure detail|try again/);
  expect(screen.getByRole("link", { name: "Check inventory in a new tab" })).toHaveAttribute("href", "/listings");
  expect(title).toHaveValue("Guitar and case");
  expect(save).toBeDisabled();
  fireEvent.submit(save.closest("form")!);
  fireEvent.click(screen.getByRole("button", { name: "I checked and the listing is missing" }));
  expect(save).toBeEnabled();
  expect(create).toHaveBeenCalledTimes(1);
  expect(replace).not.toHaveBeenCalled();
});

it("protects pending edits and clears the unload warning on the first saved frame", async () => {
  const listing = listingFixture();
  let finish!: () => void;
  update.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ ok: true, data: { ...listing, title: "New guitar" } });
  }));
  const leave = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  const cleanExits: boolean[] = [];
  // Observe the commit itself. A later query can miss a stale listener after paint.
  render(<Profiler id="editor" onRender={() => {
    if (screen.queryByText("Saved!")) cleanExits.push(leave());
  }}>
    <ListingEditor initialListing={listing} />
  </Profiler>);
  fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: "New guitar" } });
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  expect(leave()).toBe(false);
  await act(async () => finish());
  expect(cleanExits[0]).toBe(true);
  fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: "Another edit" } });
  expect(leave()).toBe(false);
});

it("warns about unsaved work on hard navigation, then allows clean exit without prompting", async () => {
  const listing = listingFixture();
  update.mockResolvedValueOnce({ ok: true, data: listing });
  const leave = () => window.dispatchEvent(new Event("beforeunload", { cancelable: true }));
  render(<ListingEditor initialListing={listing} />);
  expect(leave()).toBe(true);
  fireEvent.change(screen.getByLabelText(/^Title/), { target: { value: "Updated guitar" } });
  expect(leave()).toBe(false);
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  await screen.findByText("Saved!");
  expect(leave()).toBe(true);
  fireEvent.click(screen.getByRole("button", { name: "Close editor" }));
  expect(push).toHaveBeenCalledWith("/listings");
  expect(screen.queryByRole("dialog")).toBeNull();
});

it("explains how to repair an invalid hidden text field without changing the seller’s destinations", () => {
  render(<ListingEditor initialListing={listingFixture()} />);
  fireEvent.click(screen.getByText(/Year, finish/));
  const long = "Natural maple with a transparent glossy finish";
  fireEvent.change(screen.getByLabelText("Finish"), { target: { value: long } });
  const reverb = screen.getByRole("checkbox", { name: "Reverb" });
  fireEvent.click(reverb);
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  fireEvent.click(screen.getByRole("button", { name: /Finish must be.*Select Reverb to correct it/ }));
  expect(screen.getByRole("group", { name: "Marketplaces" })).toHaveFocus();
  expect(reverb).not.toBeChecked();
  expect(update).not.toHaveBeenCalled();
  fireEvent.click(reverb);
  fireEvent.click(screen.getByRole("button", { name: "Finish must be 35 characters or fewer." }));
  expect(screen.getByLabelText("Finish")).toHaveValue(long);
  expect(screen.getByLabelText("Finish")).toHaveFocus();
});

it("reflects the normalized saved value and returns to a clean state after an update", async () => {
  const listing = listingFixture();
  update.mockResolvedValueOnce({ ok: true, data: { ...listing, title: "Normalized title" } });
  render(<ListingEditor initialListing={listing} />);
  const title = screen.getByLabelText(/^Title/);
  fireEvent.change(title, { target: { value: "   Normalized title   " } });
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  await screen.findByText("Saved!");
  expect(title).toHaveValue("Normalized title");
  expect(screen.getByRole("button", { name: "Save Changes" })).toBeDisabled();
});

it("lets a Reverb-only seller correct the category without enabling another marketplace", async () => {
  const listing = listingFixture({ selectedPlatforms: ["reverb"], category: "" });
  update.mockResolvedValueOnce({ ok: true, data: listing });
  render(<ListingEditor initialListing={listing} />);
  fireEvent.change(screen.getByLabelText("Reverb category"), { target: { value: "Guitars" } });
  fireEvent.click(screen.getByRole("button", { name: "Save Changes" }));
  await waitFor(() => expect(update).toHaveBeenCalledWith(listing.id, expect.objectContaining({
    marketplaceDetails: expect.objectContaining({ reverbCategory: "Guitars" }), selectedPlatforms: ["reverb"],
  }), listing.updatedAt));
});
