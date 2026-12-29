import { act, fireEvent, render, screen } from "@testing-library/react";
import { unpackPhotos } from "../../../../public/capture/packet.mjs";
import { CaptureImport } from "./CaptureImport";

vi.mock("../../../../public/capture/packet.mjs", () => ({ unpackPhotos: vi.fn() }));

const idle = { active: false, paired: false, items: [] };
const qr = "data:image/png;base64,cXI=";
const item = { id: "test-id", label: "Bass amp", count: 1, opened: false };
const received = { active: true, paired: true, items: [item] };
const photo = new File(["test image"], "photo-01.jpg");
const batch = { label: item.label, files: [photo] };
const request = vi.fn<typeof fetch>();
const onImport = vi.fn(), onChanging = vi.fn();
const button = (name: string) => screen.getByRole("button", { name });
function view(existing = false) {
  return render(<CaptureImport disabled={false} existing={existing} phoneEnabled onImport={onImport} onChanging={onChanging} />);
}

function visibility(initial: DocumentVisibilityState = "visible") {
  let state = initial;
  vi.spyOn(document, "visibilityState", "get").mockImplementation(() => state);
  return (next: DocumentVisibilityState) => act(async () => {
    state = next;
    document.dispatchEvent(new Event("visibilitychange"));
  });
}

beforeEach(() => {
  vi.resetAllMocks();
  vi.stubGlobal("fetch", request);
  vi.mocked(unpackPhotos).mockResolvedValue(batch);
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

it("keeps the inbox out of an existing listing, and leaves AirDrop available on setup or session errors", async () => {
  view(true).unmount();
  expect(request).not.toHaveBeenCalled();
  request.mockResolvedValueOnce(new Response("private error", { status: 403 }))
    .mockResolvedValueOnce(Response.json(idle));
  view();
  expect(await screen.findByRole("alert")).toHaveTextContent("sign in again");
  expect(screen.queryByText("private error")).toBeNull();
  expect(screen.queryByText("Connect phone")).toBeNull();
  expect(screen.getByLabelText("Open photo pack")).toBeEnabled();
  fireEvent.click(button("Refresh inbox"));
  expect(await screen.findByRole("button", { name: "Connect phone" })).toBeEnabled();
  expect(request).toHaveBeenCalledTimes(2);
});

it("keeps the one-time QR during polling, hides it on pairing, and ignores an outstanding poll after stop", async () => {
  vi.useFakeTimers();
  const waiting = { ...idle, active: true, expiresAt: Date.now() + 120_000 };
  const expiresAt = Date.now() + 1_800_000;
  let finish!: (response: Response) => void;
  request.mockResolvedValueOnce(Response.json(idle))
    .mockResolvedValueOnce(Response.json({ ...waiting, qr }))
    .mockResolvedValueOnce(Response.json(waiting))
    .mockResolvedValueOnce(Response.json({ ...received, expiresAt }))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(Response.json({ ...idle, items: [item], expiresAt }))
    .mockResolvedValueOnce(Response.json(idle));
  await act(async () => { view(); });
  await act(async () => { fireEvent.click(button("Connect phone")); });
  const code = screen.getByRole("img", { name: "Scan to connect your phone" });
  expect(code).toHaveAttribute("src", qr);
  await act(() => vi.advanceTimersByTimeAsync(4_000));
  expect(code).toBeInTheDocument();
  await act(() => vi.advanceTimersByTimeAsync(4_000));
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.getByText(/Phone connected/)).toBeVisible();
  expect(button("Open Bass amp")).toBeEnabled();
  expect(onImport).not.toHaveBeenCalled();
  await act(() => vi.advanceTimersByTimeAsync(10_000));
  expect(request).toHaveBeenCalledTimes(5);
  await act(async () => { fireEvent.click(button("Stop receiving")); });
  expect(request.mock.calls[4][1]?.signal?.aborted).toBe(true);
  await act(async () => finish(Response.json(received)));
  expect(screen.queryByText("Stop receiving")).toBeNull();
  expect(screen.queryByText("Connect phone")).toBeNull();
  expect(button("Open Bass amp")).toBeEnabled();
  await act(() => vi.advanceTimersByTimeAsync(1_800_000));
  expect(button("Connect phone")).toBeEnabled();
  expect(request.mock.calls.map(([, init]) => JSON.parse(String(init?.body)).action))
    .toEqual(["status", "start", "status", "status", "status", "stop", "status"]);
  for (const [url, init] of request.mock.calls) {
    expect(url).toBe("/api/listings/capture");
    expect(init).toMatchObject({ method: "POST", credentials: "same-origin", cache: "no-store",
      redirect: "error", headers: { "Content-Type": "application/json" } });
  }
});

it("can stop an existing receiver without exposing a QR or loading a remote image", async () => {
  request.mockResolvedValueOnce(Response.json({ ...idle, active: true, qr: "https://untrusted.invalid/qr" }))
    .mockResolvedValueOnce(Response.json(idle));
  view();
  const stop = await screen.findByRole("button", { name: "Stop receiving" });
  expect(screen.queryByRole("img")).toBeNull();
  fireEvent.click(stop);
  expect(await screen.findByRole("button", { name: "Connect phone" })).toBeEnabled();
});

it("pauses polling in a hidden tab and waits for a fresh snapshot before showing any pack", async () => {
  vi.useFakeTimers();
  const show = visibility("hidden");
  let stale!: (response: Response) => void, current!: (response: Response) => void;
  request.mockResolvedValueOnce(Response.json(received))
    .mockImplementationOnce(() => new Promise(resolve => { stale = resolve; }))
    .mockImplementationOnce(() => new Promise(resolve => { current = resolve; }));
  await act(async () => { view(); });
  expect(request).not.toHaveBeenCalled();
  await show("visible");
  expect(button("Open Bass amp")).toBeEnabled();
  expect(screen.getByText(/Keep this panel visible/)).toBeVisible();
  expect(screen.getByText(/Phone transfers stay on this Mac/)).toHaveTextContent(/Saving a listing uploads.*private storage/);
  await act(() => vi.advanceTimersByTimeAsync(4_000));
  await show("hidden");
  expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
  expect(screen.queryByText(item.label)).toBeNull();
  await act(() => vi.advanceTimersByTimeAsync(130_000));
  expect(request).toHaveBeenCalledTimes(2);
  await show("visible");
  expect(request).toHaveBeenCalledTimes(3);
  await act(async () => stale(Response.json(received)));
  expect(screen.getByRole("status")).toHaveTextContent("Checking phone inbox");
  expect(screen.queryByText(item.label)).toBeNull();
  await act(async () => current(Response.json(idle)));
  expect(button("Connect phone")).toBeEnabled();
  expect(screen.queryByText(item.label)).toBeNull();
});

it("restores a QR only after confirming the same unexpired session and hides it on a failed refresh", async () => {
  vi.useFakeTimers();
  const show = visibility();
  const waiting = { ...idle, active: true, expiresAt: Date.now() + 120_000 };
  let finish!: (response: Response) => void;
  request.mockResolvedValueOnce(Response.json(idle))
    .mockResolvedValueOnce(Response.json({ ...waiting, qr }))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }))
    .mockResolvedValueOnce(new Response(null, { status: 503 }))
    .mockResolvedValueOnce(Response.json({ ...waiting, expiresAt: waiting.expiresAt + 1 }));
  await act(async () => { view(); });
  await act(async () => { fireEvent.click(button("Connect phone")); });
  expect(screen.getByRole("img")).toBeVisible();
  await show("hidden");
  expect(screen.queryByRole("img")).toBeNull();
  await show("visible");
  expect(screen.queryByRole("img")).toBeNull();
  await act(async () => finish(Response.json(waiting)));
  expect(screen.getByRole("img")).toHaveAttribute("src", qr);
  await show("hidden");
  await show("visible");
  expect(screen.queryByRole("img")).toBeNull();
  expect(screen.getByRole("alert")).toHaveTextContent("Couldn’t check");
  await act(async () => { fireEvent.click(button("Refresh inbox")); });
  expect(screen.queryByRole("img")).toBeNull();
  expect(button("Stop receiving")).toBeEnabled();
  expect(request).toHaveBeenCalledTimes(5);
});

it("waits for an in-progress stop before refreshing after a tab switch", async () => {
  vi.useFakeTimers();
  const show = visibility();
  let stop!: (response: Response) => void;
  request.mockResolvedValueOnce(Response.json(received))
    .mockImplementationOnce(() => new Promise(resolve => { stop = resolve; }))
    .mockResolvedValueOnce(Response.json(idle));
  await act(async () => { view(); });
  fireEvent.click(button("Stop receiving"));
  await show("hidden");
  await show("visible");
  expect(request).toHaveBeenCalledTimes(2);
  expect(screen.queryByText(item.label)).toBeNull();
  await act(async () => stop(Response.json({ ...idle, items: [item] })));
  expect(request).toHaveBeenCalledTimes(3);
  expect(button("Connect phone")).toBeEnabled();
  expect(screen.queryByText(item.label)).toBeNull();
});

it("opens only the chosen pack and locks both entry points while the editor waits", async () => {
  vi.useFakeTimers();
  let finish!: (response: Response) => void;
  request.mockResolvedValueOnce(Response.json(received))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  await act(async () => { view(); });
  const open = button("Open Bass amp");
  fireEvent.click(open);
  fireEvent.click(open);
  const picker = screen.getByLabelText("Open photo pack");
  expect(picker).toBeDisabled();
  fireEvent.change(picker, { target: { files: [new File(["other"], "other.lsphotos")] } });
  await act(() => vi.advanceTimersByTimeAsync(8_000));
  expect(request).toHaveBeenCalledTimes(2);
  expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({ action: "open", id: item.id });
  expect(unpackPhotos).not.toHaveBeenCalled();
  const photoContext = "b".repeat(64);
  await act(async () => finish(new Response("pack", { headers: { "X-Photo-Context": photoContext } })));
  expect(unpackPhotos).toHaveBeenCalledExactlyOnceWith(expect.objectContaining({ size: 4, name: expect.stringMatching(/\.lsphotos$/) }));
  expect(onImport).toHaveBeenCalledExactlyOnceWith({ ...batch, photoContext });
  expect(onChanging.mock.calls).toEqual([[true], [false]]);
  expect(picker).toBeEnabled();
});

it("checks before re-opening or removing a pack and refreshes stale items without replaying actions", async () => {
  const confirm = vi.spyOn(window, "confirm").mockReturnValue(false);
  request.mockResolvedValueOnce(Response.json({ ...idle, items: [{ ...item, opened: true }] }))
    .mockResolvedValueOnce(new Response("internal", { status: 409 }))
    .mockResolvedValueOnce(Response.json(idle));
  view();
  fireEvent.click(await screen.findByRole("button", { name: "Open again Bass amp" }));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("duplicate"));
  fireEvent.click(button("Remove Bass amp"));
  expect(confirm).toHaveBeenCalledWith(expect.stringContaining("cannot be undone"));
  expect(request).toHaveBeenCalledTimes(1);
  confirm.mockReturnValue(true);
  fireEvent.click(button("Remove Bass amp"));
  expect(await screen.findByRole("alert")).toHaveTextContent("Refresh the inbox");
  expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({ action: "remove", id: item.id });
  fireEvent.click(button("Refresh inbox"));
  expect(await screen.findByRole("button", { name: "Connect phone" })).toBeEnabled();
  expect(request).toHaveBeenCalledTimes(3);
  expect(onImport).not.toHaveBeenCalled();
});

it("downloads a validated .lsphotos copy without opening the editor or deleting the item", async () => {
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  vi.stubGlobal("URL", class extends URL {
    static createObjectURL = vi.fn(() => "blob:pack");
    static revokeObjectURL = vi.fn();
  });
  request.mockResolvedValueOnce(Response.json(received)).mockResolvedValueOnce(new Response("pack"));
  view();
  fireEvent.click(await screen.findByRole("button", { name: "Save file Bass amp" }));
  expect(await screen.findByText(/Download requested/)).toBeVisible();
  expect(click).toHaveBeenCalledTimes(1);
  expect(click.mock.instances[0]).toHaveProperty("download", expect.stringMatching(/\.lsphotos$/));
  expect(unpackPhotos).toHaveBeenCalledTimes(1);
  expect(button("Open Bass amp")).toBeEnabled();
  expect(JSON.parse(String(request.mock.calls[1][1]?.body))).toEqual({ action: "save", id: item.id });
  expect(request).toHaveBeenCalledTimes(2);
  expect(onImport).not.toHaveBeenCalled();
});

it("never imports an invalid pack or reveals reader errors", async () => {
  request.mockResolvedValueOnce(Response.json(received)).mockResolvedValueOnce(new Response("bad"));
  vi.mocked(unpackPhotos).mockRejectedValueOnce(new Error("private error"));
  view();
  fireEvent.click(await screen.findByRole("button", { name: "Open Bass amp" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Send a fresh copy");
  expect(screen.queryByText(/private error/)).toBeNull();
  expect(onImport).not.toHaveBeenCalled();
  expect(screen.getByLabelText("Open photo pack")).toBeEnabled();
});

it("aborts a pending read on navigation and ignores even a late response", async () => {
  let finish!: (response: Response) => void;
  request.mockResolvedValueOnce(Response.json(received))
    .mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  const page = view();
  fireEvent.click(await screen.findByRole("button", { name: "Open Bass amp" }));
  page.unmount();
  expect(request.mock.calls[1][1]?.signal?.aborted).toBe(true);
  await act(async () => finish(new Response("pack")));
  expect(unpackPhotos).not.toHaveBeenCalled();
  expect(onImport).not.toHaveBeenCalled();
  expect(onChanging.mock.calls).toEqual([[true]]);
});

it("refuses to open a pack without a valid session marker", async () => {
  request.mockResolvedValueOnce(Response.json(received)).mockResolvedValueOnce(new Response("pack"));
  view();
  fireEvent.click(await screen.findByRole("button", { name: "Open Bass amp" }));
  expect(await screen.findByRole("alert")).toHaveTextContent("Couldn’t open this pack");
  expect(onImport).not.toHaveBeenCalled();
});
