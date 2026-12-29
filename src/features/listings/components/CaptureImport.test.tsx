import { act, fireEvent, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { renderToString } from "react-dom/server";
import { unpackPhotos } from "../../../../public/capture/packet.mjs";
import { CaptureImport } from "./CaptureImport";

vi.mock("../../../../public/capture/packet.mjs", () => ({ unpackPhotos: vi.fn() }));
beforeEach(() => vi.resetAllMocks());
afterEach(() => { vi.unstubAllGlobals(); });

const pack = new File(["sample"], "sample.lsphotos");
const batch = { label: "Guitar stand", files: [new File(["sample"], "photo-01.jpg")] };
function pendingRead() {
  let finish!: (result: typeof batch) => void;
  vi.mocked(unpackPhotos).mockImplementationOnce(() => new Promise(resolve => { finish = resolve; }));
  return () => act(async () => finish(batch));
}

it("offers a local Capture link and accepts one pack only after hydration", () => {
  const element = <CaptureImport disabled={false} onImport={vi.fn()} onChanging={vi.fn()} />;
  const server = document.createElement("div");
  server.innerHTML = renderToString(element);
  expect(server.querySelector("input")).toBeDisabled();
  render(element);
  const link = screen.getByRole("link", { name: "Capture (opens in a new tab)" });
  expect(link).toHaveAttribute("href", "/capture/index.html");
  expect(link).toHaveAttribute("target", "_blank");
  expect(link).toHaveAttribute("rel", "noopener noreferrer");
  const picker = screen.getByLabelText("Open photo pack");
  expect(picker).toBeEnabled();
  expect(picker).toHaveAttribute("accept", ".lsphotos");
  expect(picker).not.toHaveAttribute("multiple");
  expect(picker).toHaveAccessibleDescription(/stay in this tab until you save/);
});

it("hands one batch to the editor without uploading or starting overlapping reads", async () => {
  const fetch = vi.fn(), onChanging = vi.fn(), onImport = vi.fn();
  vi.stubGlobal("fetch", fetch);
  const finish = pendingRead();
  render(<CaptureImport disabled={false} onImport={onImport} onChanging={onChanging} />);
  const picker = screen.getByLabelText("Open photo pack");
  fireEvent.change(picker, { target: { files: [] } });
  expect(onChanging).not.toHaveBeenCalled();
  fireEvent.change(picker, { target: { files: [pack] } });
  expect(picker).toBeDisabled();
  expect(screen.getByRole("status")).toHaveTextContent("Opening photo pack");
  fireEvent.change(picker, { target: { files: [pack] } });
  expect(unpackPhotos).toHaveBeenCalledExactlyOnceWith(pack);
  expect(onImport).not.toHaveBeenCalled();
  await finish();
  expect(onImport).toHaveBeenCalledExactlyOnceWith(batch);
  expect(onChanging.mock.calls).toEqual([[true], [false]]);
  expect(picker).toBeEnabled();
  expect(fetch).not.toHaveBeenCalled();
});

it("keeps reader details private and accepts the same file on retry", async () => {
  const user = userEvent.setup();
  const onImport = vi.fn(), onChanging = vi.fn();
  vi.mocked(unpackPhotos).mockRejectedValueOnce(new Error("Internal reader details")).mockResolvedValueOnce(batch);
  render(<CaptureImport disabled={false} onImport={onImport} onChanging={onChanging} />);
  const picker = screen.getByLabelText("Open photo pack");
  await user.upload(picker, pack);
  expect(screen.getByRole("alert")).toHaveTextContent("Choose a .lsphotos file");
  expect(screen.queryByText(/Internal reader details/)).toBeNull();
  expect(picker).toHaveFocus();
  expect(onImport).not.toHaveBeenCalled();
  await user.upload(picker, pack);
  expect(onChanging.mock.calls).toEqual([[true], [false], [true], [false]]);
  expect(onImport).toHaveBeenCalledExactlyOnceWith(batch);
  expect(screen.queryByRole("alert")).toBeNull();
});

it("explains recovery, respects a disabled editor and ignores late results after leaving", async () => {
  const onImport = vi.fn(), onChanging = vi.fn();
  const finish = pendingRead();
  const view = render(<CaptureImport existing disabled onImport={onImport} onChanging={onChanging} />);
  const picker = screen.getByLabelText("Open photo pack");
  expect(picker).toHaveAccessibleDescription(/select only the missing photos.*title stays the same/);
  expect(picker).toBeDisabled();
  fireEvent.change(picker, { target: { files: [pack] } });
  expect(unpackPhotos).not.toHaveBeenCalled();
  view.rerender(<CaptureImport existing disabled={false} onImport={onImport} onChanging={onChanging} />);
  fireEvent.change(picker, { target: { files: [pack] } });
  view.unmount();
  await finish();
  expect(onImport).not.toHaveBeenCalled();
  expect(onChanging.mock.calls).toEqual([[true]]);
});
