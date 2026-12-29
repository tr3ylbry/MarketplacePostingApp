import { act, useState } from "react";
import { renderToString } from "react-dom/server";
import { hydrateRoot, type Root } from "react-dom/client";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ImageGallery } from "./ImageGallery";
import { listingFixture } from "../../../test/fixtures";
import { imagesFromNames } from "../../../domain/listingImage";
import { finalizeImageAction, prepareImageAction, removeImageAction, reorderImagesAction } from "../../../app/listings/imageActions";
import { BUNDLE_TIMEOUT_MS } from "../photoBundleDownload";

vi.mock("../../../app/listings/imageActions", () => ({ prepareImageAction: vi.fn(), finalizeImageAction: vi.fn(), removeImageAction: vi.fn(), reorderImagesAction: vi.fn() }));

afterEach(() => { vi.clearAllMocks(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

function bundleListing(count: number, size = 1) {
  const listing = listingFixture({ selectedPlatforms: ["ebay", "craigslist", "reverb", "offerup", "facebook-marketplace"] });
  listing.images = imagesFromNames(listing.id, Array.from({ length: count }, (_, index) => `photo-${index}.png`)).map(image => ({ ...image, source: {
    kind: "vercel-blob", pathname: `images/${image.id}/test.png`, originalFilename: imageNameForTest(image.order), contentType: "image/png", size,
    uploadedAt: "2026-01-01T00:00:00.000Z",
  } }));
  return listing;
}
function imageNameForTest(order: number) { return `photo-${order}.png`; }
function bundleBrowser() {
  const NativeURL = URL;
  const create = vi.fn(() => "blob:synthetic-gallery-bundle"), revoke = vi.fn();
  vi.stubGlobal("URL", class extends NativeURL { static createObjectURL = create; static revokeObjectURL = revoke; });
  vi.stubGlobal("scheduler", { yield: vi.fn(async () => {}) });
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  return { create, revoke, click };
}

it("rejects an oversized plan before any photo fetch", async () => {
  bundleBrowser(); const fetch = vi.fn(); vi.stubGlobal("fetch", fetch);
  render(<ImageGallery listing={bundleListing(4, 10 * 1024 * 1024)} />);
  fireEvent.click(screen.getByRole("button", { name: "Download Photo Bundle" }));
  expect(await screen.findByRole("alert")).toHaveTextContent(/32 MiB/);
  expect(fetch).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: "Download Photo Bundle" })).toBeEnabled();
});

it("downloads only needed identities and guards repeated clicks synchronously", async () => {
  const { create } = bundleBrowser(); const listing = bundleListing(40);
  const fetch = vi.fn(async () => new Response(new Uint8Array([42]))); vi.stubGlobal("fetch", fetch);
  const view = render(<ImageGallery listing={listing} />);
  const button = screen.getByRole("button", { name: "Download Photo Bundle" });
  fireEvent.click(button); fireEvent.click(button);
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Photo bundle prepared."));
  expect(fetch).toHaveBeenCalledTimes(25); expect(create).toHaveBeenCalledTimes(1);
  expect(fetch.mock.calls.map(call => (call as unknown as [string])[0])).toEqual(listing.images.slice(0, 25).map(image => `/api/listings/${listing.id}/images/${image.id}`));
  view.unmount();
});

it("cancels a pending read, stops further fetches and restores meaningful focus", async () => {
  const { create } = bundleBrowser(); const cancel = vi.fn();
  const stream = new ReadableStream<Uint8Array>({ cancel });
  const fetch = vi.fn(async () => new Response(stream)); vi.stubGlobal("fetch", fetch);
  render(<ImageGallery listing={bundleListing(2)} />);
  fireEvent.click(screen.getByRole("button", { name: "Download Photo Bundle" }));
  await waitFor(() => expect(fetch).toHaveBeenCalledTimes(1));
  const cancelButton = screen.getByRole("button", { name: "Cancel photo bundle" });
  cancelButton.focus();
  expect(cancelButton).toHaveFocus();
  fireEvent.click(cancelButton);
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Photo bundle cancelled."));
  expect(screen.getByRole("button", { name: "Download Photo Bundle" })).toHaveFocus();
  expect(cancel).toHaveBeenCalledTimes(1); expect(stream.locked).toBe(false);
  expect(create).not.toHaveBeenCalled(); expect(fetch).toHaveBeenCalledTimes(1);
});

it("aborts on unmount and does not prepare a later download", async () => {
  const { create } = bundleBrowser(); const stream = new ReadableStream<Uint8Array>();
  const fetch = vi.fn(async () => new Response(stream)); vi.stubGlobal("fetch", fetch);
  const view = render(<ImageGallery listing={bundleListing(2)} />);
  fireEvent.click(screen.getByRole("button", { name: "Download Photo Bundle" }));
  await waitFor(() => expect(stream.locked).toBe(true));
  const abortSignal = (fetch.mock.calls[0] as unknown as [string, RequestInit])[1].signal;
  view.unmount();
  await waitFor(() => expect(stream.locked).toBe(false));
  expect(abortSignal?.aborted).toBe(true); expect(create).not.toHaveBeenCalled();
  expect(fetch).toHaveBeenCalledTimes(1);
});

it("cleans up a failed click and permits a deliberate retry", async () => {
  const { create, revoke, click } = bundleBrowser();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(new Uint8Array([42]))));
  click.mockImplementationOnce(() => { throw new Error("Synthetic click failure"); });
  const view = render(<ImageGallery listing={bundleListing(1)} />);
  fireEvent.click(screen.getByRole("button", { name: "Download Photo Bundle" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Photo bundle failed. Try again.");
  expect(screen.queryByText("Synthetic click failure")).toBeNull();
  expect(revoke).toHaveBeenCalledTimes(1); expect(document.querySelector("a[download]")).toBeNull();
  fireEvent.click(screen.getByRole("button", { name: "Download Photo Bundle" }));
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Photo bundle prepared."));
  expect(create).toHaveBeenCalledTimes(2); expect(screen.queryByRole("alert")).toBeNull();
  view.unmount();
  await waitFor(() => expect(revoke).toHaveBeenCalledTimes(2), { timeout: 1500 });
});

it("times out stalled work and returns a recoverable error", async () => {
  bundleBrowser(); const stream = new ReadableStream<Uint8Array>();
  vi.stubGlobal("fetch", vi.fn(async () => new Response(stream)));
  let expire: (() => void) | undefined;
  const nativeTimeout = setTimeout;
  vi.spyOn(globalThis, "setTimeout").mockImplementation((callback, delay, ...args) => {
    if (delay === BUNDLE_TIMEOUT_MS) expire = callback as () => void;
    return nativeTimeout(callback, delay, ...args);
  });
  render(<ImageGallery listing={bundleListing(1)} />);
  fireEvent.click(screen.getByRole("button", { name: "Download Photo Bundle" }));
  await waitFor(() => expect(stream.locked).toBe(true));
  act(() => expire!());
  expect(await screen.findByRole("alert")).toHaveTextContent("Photo bundle timed out.");
  expect(screen.getByRole("button", { name: "Download Photo Bundle" })).toBeEnabled();
  expect(stream.locked).toBe(false);
});

it("announces removal and moves focus to a remaining photo, then to upload when empty", async () => {
  vi.spyOn(window, "confirm").mockReturnValue(true);
  const initial = listingFixture(); initial.images = imagesFromNames(initial.id, ["first.png", "second.png"]);
  vi.mocked(removeImageAction).mockResolvedValueOnce({ ok: true, data: { ...initial, images: [{ ...initial.images[1], order: 0 }] } })
    .mockResolvedValueOnce({ ok: true, data: { ...initial, images: [] } });
  function Gallery() { const [listing, setListing] = useState(initial); return <ImageGallery listing={listing} onChange={setListing} />; }
  render(<Gallery />);
  fireEvent.click(screen.getByRole("button", { name: "Remove first.png" }));
  await waitFor(() => expect(screen.getByRole("listitem", { name: "Photo 1: second.png" })).toHaveFocus());
  expect(screen.getByRole("status")).toHaveTextContent("Photo removed from this local listing.");
  fireEvent.click(screen.getByRole("button", { name: "Remove second.png" }));
  await waitFor(() => expect(screen.getByLabelText("Upload photos")).toHaveFocus());
  expect(screen.getByText(/No photos yet/)).toBeVisible();
});

it("retains meaningful focus and announces the new position after reordering", async () => {
  const initial = listingFixture(); initial.images = imagesFromNames(initial.id, ["first.png", "second.png"]);
  vi.mocked(reorderImagesAction).mockResolvedValueOnce({ ok: true, data: { ...initial, images: [{ ...initial.images[1], order: 0 }, { ...initial.images[0], order: 1 }] } });
  function Gallery() { const [listing, setListing] = useState(initial); return <ImageGallery listing={listing} onChange={setListing} />; }
  render(<Gallery />); fireEvent.click(screen.getByRole("button", { name: "Move second.png earlier" }));
  await waitFor(() => expect(screen.getByRole("listitem", { name: "Photo 1: second.png" })).toHaveFocus());
  expect(screen.getByRole("status")).toHaveTextContent("Moved second.png to position 1 of 2.");
});

it("keeps server-rendered photo controls disabled until hydration attaches their handlers", async () => {
  const element = <ImageGallery listing={listingFixture()} onChange={vi.fn()} />;
  const container = document.createElement("div");
  container.innerHTML = renderToString(element);
  document.body.append(container);
  let root: Root | undefined;
  try {
    expect(within(container).getByLabelText("Upload photos")).toBeDisabled();
    await act(async () => { root = hydrateRoot(container, element); });
    expect(within(container).getByLabelText("Upload photos")).toBeEnabled();
  } finally {
    if (root) await act(async () => { root!.unmount(); });
    container.remove();
  }
});

it("downloads only the chosen part and drops the plan when saved inputs change", async () => {
  const { create } = bundleBrowser();
  const listing = bundleListing(4, 10 * 1024 * 1024);
  listing.selectedPlatforms = ["ebay"];
  const tail = listing.images[3];
  if (tail.source.kind !== "vercel-blob") throw Error();
  tail.source.size = 3 * 1024 * 1024;
  const fetch = vi.fn(async () => new Response(new Uint8Array(3 * 1024 * 1024)));
  vi.stubGlobal("fetch", fetch);
  const view = render(<ImageGallery listing={listing} />);
  fireEvent.click(screen.getByRole("button", { name: "Download Photo Bundle" }));
  const part = await screen.findByRole("button", { name: /Download part 2 of 2/ });
  expect(fetch).not.toHaveBeenCalled();
  fireEvent.click(part);
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("Part 2 of 2 prepared."));
  expect(fetch).toHaveBeenCalledTimes(1);
  expect(fetch).toHaveBeenCalledWith(`/api/listings/${listing.id}/images/${tail.id}`, expect.anything());
  expect(create).toHaveBeenCalledTimes(1);
  expect(part).toHaveFocus();
  view.rerender(<ImageGallery listing={{ ...listing, images: [tail] }} />);
  expect(screen.queryByRole("button", { name: /Download part/ })).toBeNull();
});

it("asks before removing the specific photo and leaves it intact on dismissal", () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  render(<ImageGallery listing={bundleListing(2)} onChange={vi.fn()} />);
  fireEvent.click(screen.getByRole("button", { name: "Remove photo-1.png" }));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("photo-1.png"));
  expect(removeImageAction).not.toHaveBeenCalled();
  expect(screen.getAllByRole("listitem")).toHaveLength(2);
});

it("moves an image directly to cover without swapping other photos or trusting stale positions", async () => {
  const listing = bundleListing(3);
  const [first, second, third] = listing.images;
  const changed = vi.fn();
  vi.mocked(reorderImagesAction).mockResolvedValueOnce({ ok: false, error: "The photo order changed." });
  render(<ImageGallery listing={listing} onChange={changed} />);
  expect(within(screen.getByRole("listitem", { name: "Photo 1: photo-0.png" })).getByText("Cover")).toBeVisible();
  fireEvent.click(screen.getByRole("button", { name: "Make photo-2.png cover" }));
  expect(reorderImagesAction).toHaveBeenCalledWith(listing.id, [third.id, first.id, second.id], [first.id, second.id, third.id]);
  expect(await screen.findByRole("alert")).toHaveTextContent("The photo order changed.");
  expect(changed).not.toHaveBeenCalled();
});

it("retries a failed private photo independently without requesting other originals", () => {
  render(<ImageGallery listing={bundleListing(3)} />);
  const photos = screen.getAllByRole("img");
  const sources = photos.map(image => image.getAttribute("src"));
  fireEvent.error(photos[0]); fireEvent.error(photos[1]);
  fireEvent.click(screen.getByRole("button", { name: "Retry photo-0.png" }));
  expect(screen.getByAltText("photo-0.png")).not.toHaveAttribute("src", sources[0]);
  expect(screen.getByAltText("photo-1.png")).toHaveAttribute("src", sources[1]);
  expect(screen.getByAltText("photo-2.png")).toHaveAttribute("src", sources[2]);
  expect(screen.getByRole("button", { name: "Retry photo-1.png" })).toBeEnabled();
});

function uploadBrowser(complete: boolean) {
  const abort = vi.fn();
  const send = vi.fn();
  vi.stubGlobal("XMLHttpRequest", class {
    status = 200;
    upload = {};
    onload?: () => void;
    onabort?: () => void;
    open() {}
    setRequestHeader() {}
    send() { send(); if (complete) this.onload?.(); }
    abort() { abort(); this.onabort?.(); }
  });
  return { abort, send };
}
function pendingSave() {
  type Result = Awaited<ReturnType<typeof finalizeImageAction>>;
  let resolve!: (result: Result) => void, reject!: (error: Error) => void;
  const promise = new Promise<Result>((yes, no) => { resolve = yes; reject = no; });
  return { promise, resolve, reject };
}
function selectPair() {
  const files = ["one.png", "two.png"].map(name => new File(["data"], name, { type: "image/png" }));
  fireEvent.change(screen.getByLabelText("Upload photos"), { target: { files } });
}
const prepared = { ok: true as const, data: { imageId: "synthetic-photo", url: "https://upload.invalid" } };

it("aborts an unfinished upload and never finalizes it or starts another file on navigation", async () => {
  const { send, abort } = uploadBrowser(false);
  vi.mocked(prepareImageAction).mockResolvedValueOnce(prepared);
  const view = render(<ImageGallery listing={bundleListing(0)} onChange={vi.fn()} />);
  selectPair();
  await waitFor(() => expect(send).toHaveBeenCalledOnce());
  view.unmount();
  expect(abort).toHaveBeenCalledOnce();
  expect(prepareImageAction).toHaveBeenCalledOnce();
  expect(finalizeImageAction).not.toHaveBeenCalled();
});

it("reports a partial upload and redacts transport failures", async () => {
  uploadBrowser(true);
  const changed = vi.fn();
  vi.mocked(prepareImageAction).mockResolvedValueOnce(prepared).mockRejectedValueOnce(new Error("private endpoint detail"));
  vi.mocked(finalizeImageAction).mockResolvedValueOnce({ ok: true, data: bundleListing(1) });
  render(<ImageGallery listing={bundleListing(0)} onChange={changed} />);
  selectPair();
  expect(await screen.findByRole("alert")).toHaveTextContent("1 of 2 photos saved");
  expect(screen.queryByText(/private endpoint/)).toBeNull();
  expect(changed).toHaveBeenCalledOnce();
  expect(finalizeImageAction).toHaveBeenCalledOnce();
});

it("waits for an in-flight save on stop, keeps its result and skips subsequent files", async () => {
  uploadBrowser(true);
  const changed = vi.fn();
  const pending = pendingSave();
  vi.mocked(prepareImageAction).mockResolvedValueOnce(prepared);
  vi.mocked(finalizeImageAction).mockReturnValueOnce(pending.promise);
  render(<ImageGallery listing={bundleListing(0)} onChange={changed} />);
  selectPair();
  await waitFor(() => expect(finalizeImageAction).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("button", { name: "Stop uploads" }));
  expect(screen.getByLabelText("Upload photos")).toBeDisabled();
  await act(async () => pending.resolve({ ok: true, data: bundleListing(1) }));
  expect(screen.getByRole("status")).toHaveTextContent(/stopped.*1 of 2 photos saved/i);
  expect(changed).toHaveBeenCalledOnce();
  expect(prepareImageAction).toHaveBeenCalledOnce();
  expect(screen.getByLabelText("Upload photos")).toBeEnabled();
});

it("preserves uncertainty when the response to a stopped save is lost", async () => {
  uploadBrowser(true);
  const pending = pendingSave();
  vi.mocked(prepareImageAction).mockResolvedValueOnce(prepared);
  vi.mocked(finalizeImageAction).mockReturnValueOnce(pending.promise);
  render(<ImageGallery listing={bundleListing(0)} onChange={vi.fn()} />);
  selectPair();
  await waitFor(() => expect(finalizeImageAction).toHaveBeenCalledOnce());
  fireEvent.click(screen.getByRole("button", { name: "Stop uploads" }));
  await act(async () => pending.reject(new Error("sensitive details")));
  expect(screen.getByRole("alert")).toHaveTextContent(/could not confirm/i);
  expect(screen.queryByText(/sensitive details/)).toBeNull();
  expect(screen.queryByText(/0 of 2 photos saved/)).toBeNull();
  expect(finalizeImageAction).toHaveBeenCalledOnce();
  expect(prepareImageAction).toHaveBeenCalledOnce();
});

it("names duplicate photos by position and can promote the last one directly to cover", async () => {
  const initial = bundleListing(3);
  const [first, second, third] = initial.images;
  third.source = { ...first.source };
  vi.mocked(reorderImagesAction).mockResolvedValueOnce({ ok: true, data: {
    ...initial, images: [third, first, second].map((image, order) => ({ ...image, order })),
  } });
  function Gallery() { const [listing, setListing] = useState(initial); return <ImageGallery listing={listing} onChange={setListing} />; }
  render(<Gallery />);
  fireEvent.click(screen.getByRole("button", { name: "Make photo-0.png (photo 3) cover" }));
  await waitFor(() => expect(screen.getAllByRole("listitem")[0]).toHaveFocus());
  const rows = screen.getAllByRole("listitem");
  expect(rows.map(row => row.dataset.imageId)).toEqual([third.id, first.id, second.id]);
  expect(within(rows[0]).getByText("Cover")).toBeVisible();
  expect(within(rows[1]).getByRole("button", { name: "Remove photo-0.png (photo 2)" })).toBeEnabled();
});

it("prevents duplicate file delivery and retries a lost save only with the same reservation", async () => {
  const { send } = uploadBrowser(true);
  const changed = vi.fn();
  const listing = bundleListing(0);
  vi.mocked(prepareImageAction).mockResolvedValueOnce(prepared);
  vi.mocked(finalizeImageAction).mockRejectedValueOnce(new Error("lost")).mockResolvedValueOnce({ ok: true, data: bundleListing(1) });
  render(<ImageGallery listing={listing} onChange={changed} />);
  const dropTarget = screen.getByText("Upload photos");
  const dataTransfer = { files: [new File(["data"], "one.png", { type: "image/png" })], types: ["Files"] };
  fireEvent.dragOver(dropTarget, { dataTransfer });
  fireEvent.drop(dropTarget, { dataTransfer });
  fireEvent.drop(dropTarget, { dataTransfer });
  await waitFor(() => expect(screen.getByRole("status")).toHaveTextContent("1 photo saved privately."));
  expect(prepareImageAction).toHaveBeenCalledOnce();
  expect(send).toHaveBeenCalledOnce();
  expect(vi.mocked(finalizeImageAction).mock.calls).toEqual([
    [listing.id, prepared.data.imageId], [listing.id, prepared.data.imageId],
  ]);
  expect(changed).toHaveBeenCalledOnce();
});
