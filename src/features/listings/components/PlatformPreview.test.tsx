import { act, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { PlatformPreview } from "./PlatformPreview";
import { listingFixture } from "../../../test/fixtures";

it("navigates registered previews, shows validation, and copies a generated field", async () => {
  const user = userEvent.setup();
  const listing = listingFixture({ category: "" });
  render(<PlatformPreview listing={listing} />);
  expect(screen.getByText("1 / 2")).toBeInTheDocument();
  await user.click(screen.getByRole("button", { name: /Copy Item Title/i }));
  expect(await navigator.clipboard.readText()).toBe(listing.title);
  expect(screen.getByRole("status", { name: "Marketplace preview position" })).toHaveTextContent("1 / 2");
  expect(screen.getByText("Preview text copied.")).toHaveAttribute("role", "status");
  await user.click(screen.getByRole("button", { name: "Next marketplace preview" }));
  expect(screen.getByText("2 / 2")).toBeInTheDocument();
  expect(screen.getByText(/Category is required for Reverb/)).toBeInTheDocument();
  expect(screen.getByText("0.00")).toBeInTheDocument();
});

it("explains clipboard rejection without claiming the text was copied", async () => {
  const user = userEvent.setup();
  vi.spyOn(navigator.clipboard, "writeText").mockRejectedValueOnce(new Error("Denied"));
  render(<PlatformPreview listing={listingFixture()} />);
  await user.click(screen.getByRole("button", { name: /Copy Item Title/i }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Select and copy the preview text manually.");
  expect(screen.queryByText("Preview text copied.")).not.toBeInTheDocument();
});

it("handles a listing with no selected marketplaces", () => {
  render(<PlatformPreview listing={listingFixture({ selectedPlatforms: [] })} />);
  expect(screen.getByText("No marketplaces selected")).toBeInTheDocument();
});

it("excludes legacy filenames from available preview photos just like the ZIP", () => {
  const listing = listingFixture();
  listing.images = [
    { id: "old", listingId: listing.id, order: 0, source: { kind: "filename", name: "missing.png" } },
    { id: "file", listingId: listing.id, order: 1, source: { kind: "vercel-blob", pathname: "private", originalFilename: "saved.png",
      size: 50, contentType: "image/png", uploadedAt: listing.updatedAt } },
  ];
  render(<PlatformPreview listing={listing} />);
  expect(screen.getByText(/Legacy filenames are excluded/)).toBeVisible();
  expect(screen.getByText("1. saved.png")).toBeVisible();
  expect(screen.queryByText(/missing.png/)).toBeNull();
});

it("jumps directly to a manual preview with its own missing fields and shared-site labels", async () => {
  const user = userEvent.setup();
  render(<PlatformPreview listing={listingFixture({ selectedPlatforms: ["ebay", "facebook-marketplace", "craigslist"] })} />);
  await user.click(screen.getByRole("button", { name: "Craigslist" }));
  expect(screen.getByText(/Zip code is required/)).toBeVisible();
  await user.click(screen.getByRole("button", { name: "Facebook Marketplace" }));
  expect(screen.getByRole("button", { name: "Facebook Marketplace" })).toHaveAttribute("aria-pressed", "true");
  expect(screen.queryByText(/Zip code is required/)).not.toBeInTheDocument();
  expect(screen.queryByRole("link", { name: "OfferUp" })).toBeNull();
});

it("shows one destination link and no redundant navigation when only one site is selected", () => {
  render(<PlatformPreview listing={listingFixture({ selectedPlatforms: ["ebay"] })} />);
  expect(screen.getAllByRole("link", { name: "eBay" })).toHaveLength(1);
  expect(screen.queryByRole("button", { name: "Next marketplace preview" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Previous marketplace preview" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Copy Category" })).toBeNull();
  expect(screen.getByText("Suggested: Guitars")).toBeVisible();
});

it.each(["success", "failure"])("ignores a late copy %s after switching destinations", async result => {
  const user = userEvent.setup();
  let finish!: () => void;
  vi.spyOn(navigator.clipboard, "writeText").mockImplementationOnce(() => new Promise<void>((resolve, reject) => {
    finish = result === "success" ? resolve : () => reject(new Error("rejected"));
  }));
  render(<PlatformPreview listing={listingFixture()} />);
  await user.click(screen.getByRole("button", { name: "Copy Item Title" }));
  await user.click(screen.getByRole("button", { name: "Next marketplace preview" }));
  await act(async () => finish());
  expect(screen.queryByText("Preview text copied.")).toBeNull();
  expect(screen.queryByRole("alert")).toBeNull();
});

it("keeps seller cost private and offers copy for the exact description text and zero shipping", async () => {
  const user = userEvent.setup();
  const listing = listingFixture({ acquisitionCost: { currency: "USD", amount: 39.21 },
    description: "Okay shape. Read details.\n\nIncludes padded bag.", selectedPlatforms: ["reverb"] });
  render(<PlatformPreview listing={listing} />);
  expect(screen.queryByText(/39\.21|what you paid/i)).toBeNull();
  await user.click(screen.getByRole("button", { name: "Copy Description" }));
  expect(await navigator.clipboard.readText()).toBe(listing.description);
  await user.click(screen.getByRole("button", { name: "Copy Shipping Rate" }));
  expect(await navigator.clipboard.readText()).toBe("0.00");
});
