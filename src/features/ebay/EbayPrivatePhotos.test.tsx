import { act, render, screen, fireEvent, waitFor } from "@testing-library/react";
import { renderToString } from "react-dom/server";
import { EbayPrivatePhotos } from "./EbayPrivatePhotos";
const { prepare, simulate } = vi.hoisted(() => ({ prepare: vi.fn(), simulate: vi.fn() }));
vi.mock("../../app/listings/[id]/ebay/actions", () => ({ prepareEbayPrivateImageAction: prepare, simulateEbayMediaAction: simulate }));
const props = { listingId: "listing", version: "version", connected: true, photos: [{ id: "image", order: 0, name: "synthetic.png", supported: true }] };
beforeEach(() => { vi.resetAllMocks(); });
afterEach(() => vi.useRealTimers());

it("expires a temporary review visibly without another provider or storage action", async () => {
  vi.useFakeTimers();
  prepare.mockResolvedValueOnce({ ok: true, data: { width: 500, height: 600, size: 1200, expiresAt: new Date(Date.now() + 1000).toISOString() } });
  render(<EbayPrivatePhotos {...props} />);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Validate photo 1" })));
  expect(screen.getByText(/Photo verified for local export review/)).toBeVisible();
  await act(async () => vi.advanceTimersByTime(1001));
  expect(screen.getByRole("status")).toHaveTextContent("Photo review expired. Validate this photo again.");
  expect(screen.queryByText(/Photo verified for local export review/)).not.toBeInTheDocument();
  expect(prepare).toHaveBeenCalledTimes(1);
  expect(screen.getByRole("button", { name: "Validate photo 1" })).toBeEnabled();
});
it("makes no passive calls and keeps upload unavailable even after hydration", () => {
  const html = renderToString(<EbayPrivatePhotos {...props} />);
  expect(html).toContain('disabled=""'); expect(prepare).not.toHaveBeenCalled();
  render(<EbayPrivatePhotos {...props} />);
  expect(prepare).not.toHaveBeenCalled(); expect(screen.getByRole("button", { name: "Upload to eBay — unavailable" })).toBeDisabled();
  expect(screen.queryByRole("button", { name: /Simulate media/ })).toBeNull(); expect(simulate).not.toHaveBeenCalled();
  expect(screen.getByText(/Sending photos to eBay is not available yet/)).toBeVisible();
});
it("offers only an explicit isolated simulation and displays only its safe state", async () => {
  simulate.mockResolvedValue({ ok: true, data: { state: "confirmed", simulation: true } });
  render(<EbayPrivatePhotos {...props} simulationAvailable />);
  expect(simulate).not.toHaveBeenCalled();
  fireEvent.click(screen.getByRole("button", { name: "Simulate media attempt for photo 1" }));
  expect(await screen.findByText(/Simulated response recorded/)).toBeVisible();
  expect(simulate).toHaveBeenCalledExactlyOnceWith("listing", "version", "image");
  expect(screen.getByRole("button", { name: "Upload to eBay — unavailable" })).toBeDisabled();
});
it("validates only the explicitly selected image and shows no source or provider capability", async () => {
  prepare.mockResolvedValueOnce({ ok: true, data: { imageId: "image", width: 500, height: 600, size: 1200, expiresAt: "2099-01-01T00:00:00.000Z", exportEnabled: false, exportStatus: "not-attempted" } });
  render(<EbayPrivatePhotos {...props} />); fireEvent.click(screen.getByRole("button", { name: "Validate photo 1" }));
  expect(await screen.findByText(/Photo verified for local export review/)).toHaveTextContent("500 × 600");
  expect(prepare).toHaveBeenCalledExactlyOnceWith("listing", "version", "image");
  expect(screen.getByText(/Export not attempted/)).toBeVisible(); expect(screen.getByRole("button", { name: "Upload to eBay — unavailable" })).toBeDisabled();
});
it.each(["unsupported", "disconnected", "empty"])("handles %s without a provider request", kind => {
  render(<EbayPrivatePhotos {...props} connected={kind !== "disconnected"} photos={kind === "empty" ? [] : [{ ...props.photos[0], supported: kind !== "unsupported" }]} />);
  if (kind === "empty") expect(screen.getByText(/No local photos/)).toBeVisible();
  else expect(screen.getByRole("button", { name: "Validate photo 1" })).toBeDisabled();
  expect(prepare).not.toHaveBeenCalled();
});
it("clears an earlier review when a repeated explicit check fails", async () => {
  prepare.mockResolvedValueOnce({ ok: true, data: { width: 500, height: 500, size: 1000, expiresAt: "2099-01-01T00:00:00.000Z" } }).mockResolvedValueOnce({ ok: false, error: "Photo changed. Reload." });
  render(<EbayPrivatePhotos {...props} />); const button = screen.getByRole("button", { name: "Validate photo 1" });
  fireEvent.click(button); await screen.findByText(/Photo verified for local export review/);
  await waitFor(() => expect(button).toBeEnabled()); fireEvent.click(button);
  expect(await screen.findByRole("alert")).toHaveTextContent("Photo changed"); expect(screen.queryByText(/Photo verified for local export review/)).not.toBeInTheDocument();
});

it("withdraws only the selected photo's stale result while a recheck is pending", async () => {
  const data = { width: 500, height: 600, size: 1200, expiresAt: "2099-01-01T00:00:00.000Z" };
  let finish!: () => void;
  const recheck = new Promise(resolve => {
    finish = () => resolve({ ok: false, error: "Photo changed. Reload." });
  });
  prepare.mockResolvedValueOnce({ ok: true, data })
    .mockResolvedValueOnce({ ok: true, data: { ...data, width: 800 } })
    .mockReturnValueOnce(recheck);
  render(<EbayPrivatePhotos {...props} photos={[...props.photos, {
    id: "second", name: "rear.png", supported: true, order: 1,
  }]} />);
  const first = screen.getByRole("button", { name: "Validate photo 1" });
  const second = screen.getByRole("button", { name: "Validate photo 2" });
  await act(async () => fireEvent.click(first));
  await act(async () => fireEvent.click(second));
  expect(screen.getByText(/500 × 600/)).toBeVisible();
  fireEvent.click(first);
  try {
    expect(first).toBeDisabled();
    expect(screen.getByText(/Validating private photo/)).toBeVisible();
    expect(screen.queryByText(/500 × 600/)).not.toBeInTheDocument();
    expect(screen.getByText(/800 × 600/)).toBeVisible();
  } finally {
    await act(async () => { finish(); await recheck; });
  }
  expect(screen.getByRole("alert")).toHaveTextContent("Photo changed");
  expect(screen.queryByText(/500 × 600/)).not.toBeInTheDocument();
  expect(screen.getByText(/800 × 600/)).toBeVisible();
  expect(prepare).toHaveBeenCalledTimes(3);
  expect(screen.getByRole("button", { name: "Upload to eBay — unavailable" })).toBeDisabled();
});

it("does not present a review that expired before its response arrived", async () => {
  vi.useFakeTimers();
  const expiresAt = new Date(Date.now() + 1000).toISOString();
  prepare.mockImplementationOnce(async () => {
    vi.advanceTimersByTime(1001);
    return { ok: true, data: { width: 500, height: 600, size: 1200, expiresAt } };
  });
  render(<EbayPrivatePhotos {...props} />);
  await act(async () => fireEvent.click(screen.getByRole("button", { name: "Validate photo 1" })));
  expect(screen.getByRole("status")).toHaveTextContent("Photo review expired");
  expect(screen.queryByText(/Photo verified/)).not.toBeInTheDocument();
  expect(prepare).toHaveBeenCalledTimes(1);
});
