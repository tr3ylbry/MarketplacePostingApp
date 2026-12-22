import userEvent from "@testing-library/user-event";
import { render, screen } from "@testing-library/react";
import { listingFixture } from "../../../test/fixtures";
import { createMarketplaceListing } from "../../../domain/marketplaceListing";
import { imagesFromNames } from "../../../domain/listingImage";
import { MarketplaceProgress } from "./MarketplaceProgress";

const connected = { environment: "sandbox" as const, shop: "shop-one", reconnect: false,
  attempted: null, requestShop: null, reference: null };

it("keeps the preview accessible without a connection or photos, and checks Reverb separately", () => {
  const listing = listingFixture({ attributes: {} });
  const { rerender } = render(<MarketplaceProgress listing={listing} reverb={null} />);
  expect(screen.getByText(/Saved status unavailable/)).toBeVisible();
  expect(screen.getByRole("link", { name: "Prepare eBay review" })).toHaveAttribute("href", "/listings/" + listing.id + "/ebay");
  expect(screen.getByText("Local preview only")).toBeVisible();
  expect(screen.queryByRole("button")).toBeNull();
  rerender(<MarketplaceProgress listing={listing} reverb={{ ...connected, shop: null }} />);
  expect(screen.getByText("Disconnected")).toBeVisible();
  rerender(<MarketplaceProgress listing={listing} reverb={connected} />);
  expect(screen.getByText(/brand, model, a private photo/)).toBeVisible();
});

it("keeps old, mismatched and uncertain records out of a new draft recommendation", () => {
  const listing = listingFixture();
  const record = { ...createMarketplaceListing(listing.id, "reverb"), providerEnvironment: "sandbox" as const,
    externalListingId: "ref-one", providerShopId: connected.shop, providerState: "draft", providerCheckedAt: listing.updatedAt };
  listing.marketplaceListings = [record, createMarketplaceListing(listing.id, "ebay")];
  const { rerender, container } = render(<MarketplaceProgress listing={listing} reverb={connected} />);
  expect(screen.getByText(/already has a local eBay record/)).toBeVisible();
  expect(screen.getByText("Draft on file")).toBeVisible();
  expect(container.querySelector("time")).toHaveAttribute("datetime", listing.updatedAt);
  for (const snapshot of [{ ...connected, shop: "another" }, { ...connected, reference: "another" }]) {
    rerender(<MarketplaceProgress listing={listing} reverb={snapshot} />);
    expect(screen.getByText(/Conflicting shop/)).toBeVisible();
    expect(container.querySelector("time")).toBeNull();
  }
  rerender(<MarketplaceProgress listing={listing} reverb={{ ...connected, reconnect: true }} />);
  expect(screen.getByText("Reconnect required")).toBeVisible();
  rerender(<MarketplaceProgress listing={listing} reverb={{ ...connected, attempted: true, requestShop: connected.shop }} />);
  expect(screen.getByText(/Do not create another draft/)).toBeVisible();
  expect(container.textContent).not.toMatch(/shop-one|ref-one/);
  expect(screen.getByRole("link", { name: "Review Reverb status" })).toHaveAttribute("href", "/listings/" + listing.id + "/reverb");
});

it("keeps the manual eBay handoff tied to saved files and selections", () => {
  const listing = listingFixture();
  listing.images = imagesFromNames(listing.id, ["legacy.jpg"]);
  const { rerender } = render(<MarketplaceProgress listing={listing} reverb={connected} />);
  expect(screen.queryByRole("link", { name: "photo bundle" })).toBeNull();
  expect(screen.getByText(/replacement files/)).toBeVisible();
  listing.images.push(...Array.from({ length: 25 }, (_, n) => ({
    id: crypto.randomUUID(), listingId: listing.id, order: n + 1,
    source: { kind: "vercel-blob" as const, contentType: "image/png" as const, size: 100,
      originalFilename: "photo.png", pathname: "private-path", uploadedAt: listing.updatedAt },
  })));
  rerender(<MarketplaceProgress listing={listing} reverb={connected} />);
  expect(screen.getByText(/first 24 saved photos/)).toBeVisible();
  expect(screen.getByRole("link", { name: "photo bundle" })).toHaveAttribute("href", "#listing-photos");
  rerender(<MarketplaceProgress listing={{ ...listing, selectedPlatforms: ["reverb"] }} reverb={connected} />);
  expect(screen.queryByRole("link", { name: "photo bundle" })).toBeNull();
});

const { saveNote } = vi.hoisted(() => ({ saveNote: vi.fn() }));
vi.mock("../../../app/listings/actions", () => ({ setManualPostAction: saveNote }));

it("shows deselected post reminders, keeps closed items clear-only and reports version conflicts", async () => {
  const user = userEvent.setup();
  const listing = listingFixture({ selectedPlatforms: ["offerup", "facebook-marketplace"] });
  listing.status = "sold";
  listing.marketplaceListings = [{ id: "local-note-v1:synthetic", listingId: listing.id,
    marketplace: "craigslist", status: "published", publishedAt: listing.updatedAt }];
  saveNote.mockResolvedValueOnce({ ok: false, error: "Reload and review it." });
  render(<MarketplaceProgress listing={listing} reverb={connected} />);
  expect(screen.getByText(/No longer selected/)).toBeVisible();
  expect(screen.getByText(/remove any open ads/)).toBeVisible();
  expect(screen.queryByRole("button", { name: /Mark as posted/ })).toBeNull();
  await user.click(screen.getByRole("button", { name: "Clear note · Craigslist" }));
  expect(saveNote).toHaveBeenCalledWith(listing.id, "craigslist", false, listing.updatedAt);
  expect(await screen.findByRole("alert")).toHaveTextContent("Reload and review");
  expect(screen.getByText(/Marked posted/)).toBeVisible();
});
