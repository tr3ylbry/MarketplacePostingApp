import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { unpackPhotos } from "../../../../public/capture/packet.mjs";
import { createListingAction } from "../../../app/listings/actions";
import { listingFixture } from "../../../test/fixtures";
import { uploadPhotos } from "../photoBatch";
import { imagesFromNames } from "../../../domain/listingImage";
import { ImageGallery } from "./ImageGallery";
import { ListingEditor } from "./ListingEditor";

const { replace, push } = vi.hoisted(() => ({ replace: vi.fn(), push: vi.fn() }));
vi.mock("next/navigation", () => ({ useRouter: () => ({ replace, push }) }));
vi.mock("../../../app/listings/actions", () => ({ createListingAction: vi.fn() }));
vi.mock("../../../app/listings/imageActions", () => ({}));
vi.mock("../photoBatch", () => ({ uploadPhotos: vi.fn() }));
vi.mock("../../../../public/capture/packet.mjs", () => ({ unpackPhotos: vi.fn() }));

const item = listingFixture({ title: "Practice amp" });
const files = ["photo-01.jpg", "photo-02.jpg"].map(name => new File(["image"], name));
const create = vi.mocked(createListingAction);
const upload = vi.mocked(uploadPhotos);
beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = vi.fn(() => "blob:preview");
    static revokeObjectURL = vi.fn();
  });
  vi.mocked(unpackPhotos).mockResolvedValue({ label: item.title, files });
  create.mockResolvedValue({ ok: true, data: item });
});
afterEach(() => vi.unstubAllGlobals());

async function open() {
  const view = render(<ListingEditor initialListing={null} />);
  fireEvent.change(screen.getByLabelText("Open photo pack"), {
    target: { files: [new File(["pack"], "practice.lsphotos")] },
  });
  await screen.findByDisplayValue(item.title);
  expect(window.dispatchEvent(new Event("beforeunload", { cancelable: true }))).toBe(false);
  fireEvent.click(screen.getByRole("checkbox", { name: "eBay" }));
  fireEvent.change(screen.getByLabelText(/^Description/), { target: { value: item.description } });
  fireEvent.change(screen.getByLabelText(/^Price/), { target: { value: "250" } });
  expect(create).not.toHaveBeenCalled();
  expect(upload).not.toHaveBeenCalled();
  const save = screen.getByRole("button", { name: "Save listing & upload 2" });
  await act(async () => { fireEvent.click(save); fireEvent.click(save); });
  return view;
}

it("keeps an unconfirmed create separate from permission to upload", async () => {
  create.mockRejectedValueOnce(new Error("raw detail"));
  await open();
  expect(await screen.findByRole("alert")).toHaveTextContent("couldn’t confirm the save");
  expect(create).toHaveBeenCalledTimes(1);
  expect(upload).not.toHaveBeenCalled();
  expect(screen.getByRole("button", { name: /Save listing/ })).toBeDisabled();
});

it.each(["partial", "uncertain", "changed"])("opens recovery only for the saved item after %s attachment", async kind => {
  upload.mockImplementationOnce(async (_, __, _signal, _status, saved) => {
    saved(kind === "changed" ? { ...item, title: "Changed elsewhere" } : item);
    if (kind === "uncertain") throw new Error("raw detail");
    if (kind === "changed") saved(item);
    return "stopped";
  });
  await open();
  const message = await screen.findByRole("alert");
  expect(upload.mock.calls[0][0].id).toBe(item.id);
  expect(upload.mock.calls[0][1]).toEqual(files);
  expect(message).toHaveFocus();
  expect(message).toHaveTextContent(kind === "changed" ? "changed during upload" :
    kind === "uncertain" ? "Could not confirm all photos" : "1 of 2 photos saved");
  expect(message).toHaveTextContent("Listing saved. Check your photos.");
  expect(message).not.toHaveTextContent("raw detail");
  expect(screen.getByRole("link")).toHaveAttribute("href", "/listings/" + item.id + "/edit#listing-photos");
  expect(create).toHaveBeenCalledTimes(1);
  expect(upload).toHaveBeenCalledTimes(1);
  expect(replace).not.toHaveBeenCalled();
});

it("honors stop while the last finalize settles without permitting another create", async () => {
  let finish!: () => void;
  upload.mockImplementationOnce(async (_, __, _signal, status, saved) => {
    saved(item);
    status("Saving final photo…");
    await new Promise<void>(resolve => { finish = resolve; });
    saved({ ...item, images: imagesFromNames(item.id, files.map(file => file.name)) });
    return "done";
  });
  await open();
  fireEvent.click(await screen.findByRole("button", { name: "Stop uploads" }));
  expect(replace).not.toHaveBeenCalled();
  expect(upload.mock.calls[0][2].aborted).toBe(true);
  await act(async () => finish());
  expect(screen.getByText("2 of 40 slots used")).toBeVisible();
  expect(replace).toHaveBeenCalledWith("/listings/" + item.id + "/edit");
  expect(create).toHaveBeenCalledTimes(1);
  expect(URL.revokeObjectURL).toHaveBeenCalledTimes(2);
});

it("does not start a photo upload after leaving during listing creation", async () => {
  let finish!: () => void;
  create.mockImplementationOnce(() => new Promise(resolve => {
    finish = () => resolve({ ok: true, data: item });
  }));
  const view = await open();
  await waitFor(() => expect(create).toHaveBeenCalledTimes(1));
  view.unmount();
  await act(async () => finish());
  expect(upload).not.toHaveBeenCalled();
  expect(replace).not.toHaveBeenCalled();
});

it("keeps the selection open when the pack exceeds available gallery slots", async () => {
  const images = imagesFromNames(item.id, Array.from({ length: 39 }, (_, i) => i + ".jpg"));
  render(<ImageGallery listing={{ ...item, images }} onChange={vi.fn()} />);
  fireEvent.change(screen.getByLabelText("Open photo pack"), {
    target: { files: [new File(["pack"], "practice.lsphotos")] },
  });
  fireEvent.click(await screen.findByLabelText("Photo 1"));
  fireEvent.click(screen.getByLabelText("Photo 2"));
  expect(screen.getByRole("alert")).toHaveTextContent("Remaining slots: 1");
  expect(screen.getByText("Upload selected photos (2)")).toBeDisabled();
  fireEvent.click(screen.getByLabelText("Photo 1"));
  expect(screen.getByText("Upload selected photos (1)")).toBeEnabled();
  expect(screen.getByLabelText("Photo 2")).toBeChecked();
  expect(upload).not.toHaveBeenCalled();
});

it("excludes broken previews without rejecting HEIC awaiting conversion", async () => {
  const heic = new File(["sample"], "phone.heic", { type: "image/heic" });
  vi.mocked(unpackPhotos).mockResolvedValueOnce({ label: item.title, files: [...files, heic] });
  const { container } = render(<ListingEditor initialListing={null} />);
  fireEvent.change(screen.getByLabelText("Open photo pack"), {
    target: { files: [new File(["pack"], "practice.lsphotos")] },
  });
  await screen.findByDisplayValue(item.title);
  await waitFor(() => expect(container.querySelectorAll(".capture-selection img")).toHaveLength(3));
  const images = container.querySelectorAll(".capture-selection img");
  await act(async () => { for (const image of images) fireEvent.error(image); });
  for (const index of [1, 2]) {
    const box = screen.getByRole("checkbox", { name: new RegExp("Photo " + index) });
    expect(box).toBeDisabled();
    expect(box).not.toBeChecked();
  }
  expect(screen.getByRole("checkbox", { name: /Photo 3/ })).toBeChecked();
  expect(screen.getByText("Save listing & upload 1")).toBeVisible();
  expect(create).not.toHaveBeenCalled();
});
