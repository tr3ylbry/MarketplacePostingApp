// @vitest-environment node
import type { SQL } from "drizzle-orm";
import { PgDialect } from "drizzle-orm/pg-core";

const { settings, getSession, liveRows, listen } = vi.hoisted(() => ({
  settings: vi.fn(), getSession: vi.fn(), liveRows: vi.fn(), listen: vi.fn(),
}));
vi.mock("../../../../infrastructure/capture/settings", () => ({ captureSettings: settings }));
vi.mock("../../../../infrastructure/capture/receiver", () => ({ listenForPhotos: listen }));
vi.mock("../../../../auth/server", () => ({ getAuth: () => ({ api: { getSession } }) }));
vi.mock("../../../../infrastructure/db/client", () => ({
  getDatabase: () => ({
    select: () => ({ from: () => ({ where: (condition: SQL) => ({ limit: () => liveRows(condition) }) }) }),
  }),
}));

const origin = "http://127.0.0.1:3000";
const url = origin + "/api/listings/capture";
const id = "ae55fc14-ad7f-4705-b3fd-1c60eced67a3";
const empty = { active: false, paired: false, items: [] };
const status = { active: true, paired: false, items: [{ id, label: "Test pack", count: 1, opened: false }] };
const inbox = {
  empty: vi.fn(), visit: vi.fn(), open: vi.fn(), remove: vi.fn(), stop: vi.fn(), dispose: vi.fn(),
};
const session = (userId = "user-a", sessionId = "session-a") =>
  ({ user: { id: userId }, session: { id: sessionId, userId } });
let POST: typeof import("./route").POST;

beforeEach(async () => {
  // The route keeps its inbox across requests in a single Node process.
  vi.resetModules();
  vi.stubGlobal("listingStudioCapture", {});
  ({ POST } = await import("./route"));
  vi.resetAllMocks();
  settings.mockReturnValue({ origin });
  getSession.mockResolvedValue(session());
  liveRows.mockResolvedValue([{ id: "session-a" }]);
  inbox.empty.mockReturnValue(false);
  inbox.visit.mockReturnValue(status);
  inbox.open.mockReturnValue(new Uint8Array([1, 2, 3]));
  listen.mockResolvedValue({ inbox, qr: "test-qr" });
});
afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function request(command: object, signal?: AbortSignal) {
  const body = JSON.stringify(command);
  return new Request(url, { method: "POST", signal, body, headers: {
    origin, host: new URL(origin).host, "sec-fetch-site": "same-origin",
    "content-type": "application/json", "content-length": String(Buffer.byteLength(body)),
  } });
}
const start = () => POST(request({ action: "start" }));
const check = () => POST(request({ action: "status" }));
async function refused(response: Response, expected: number) {
  expect(response.status).toBe(expected);
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(await response.text()).toBe("");
}

it("keeps the endpoint unavailable without explicit configuration", async () => {
  settings.mockReturnValue(null);
  await refused(await start(), 404);
  expect(getSession).not.toHaveBeenCalled();
  expect(listen).not.toHaveBeenCalled();
});

it.each([
  ["origin", "https://example.invalid"], ["host", "localhost:3000"], ["sec-fetch-site", "cross-site"],
  ["forwarded", "proto=http"], ["x-forwarded-for", "192.0.2.1"], ["x-forwarded-host", "localhost"],
  ["x-forwarded-proto", "https"], ["x-forwarded-port", "3001"],
])("rejects a conflicting %s before authentication", async (header, value) => {
  const req = request({ action: "start" });
  req.headers.set(header, value);
  await refused(await POST(req), 403);
  expect(getSession).not.toHaveBeenCalled();
  expect(listen).not.toHaveBeenCalled();
});

it("requires a bounded JSON command without client identity or arbitrary item keys", async () => {
  for (const [key, value] of [["content-length", "257"], ["transfer-encoding", "chunked"], ["content-type", "text/plain"]]) {
    const req = request({ action: "start" });
    req.headers.set(key, value);
    await refused(await POST(req), 400);
  }
  await refused(await POST(request({ action: "start", userId: "user-a" })), 400);
  await refused(await POST(request({ action: "open", id: "unknown" })), 400);
  expect(getSession).not.toHaveBeenCalled();
});

it("requires a consistent authenticated session and withholds provider errors", async () => {
  getSession.mockResolvedValueOnce(null).mockResolvedValueOnce({ ...session(), user: { id: "user-b" } })
    .mockResolvedValueOnce(session("legacy-unclaimed", "session-a"))
    .mockRejectedValueOnce(new Error("private auth details"));
  await refused(await start(), 401);
  await refused(await start(), 401);
  await refused(await start(), 401);
  await refused(await start(), 503);
  expect(listen).not.toHaveBeenCalled();
});

it("returns a QR only at start and serves private pack bytes to the original session", async () => {
  expect(await (await check()).json()).toEqual(empty);
  expect(await (await start()).json()).toEqual({ ...status, qr: "test-qr" });
  await refused(await start(), 409);
  expect(await (await check()).json()).toEqual(status);
  const response = await POST(request({ action: "open", id }));
  expect(response.headers.get("cache-control")).toBe("private, no-store");
  expect(response.headers.get("cross-origin-resource-policy")).toBe("same-origin");
  expect(response.headers.get("content-type")).toBe("application/octet-stream");
  expect(new Uint8Array(await response.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  expect(inbox.open).toHaveBeenCalledWith(id, "open");
  expect(response.headers.get("X-Photo-Context")).toMatch(/^[0-9a-f]{64}$/);
  const backup = await POST(request({ action: "save", id }));
  expect(inbox.open).toHaveBeenCalledWith(id, "save");
  expect(backup.headers.has("X-Photo-Context")).toBe(false);
  await POST(request({ action: "remove", id }));
  await POST(request({ action: "stop" }));
  expect(inbox.remove).toHaveBeenCalledWith(id);
  expect(inbox.stop).toHaveBeenCalledOnce();
});

it.each([["user-a", "session-b"], ["user-b", "session-a"]])(
  "isolates the inbox from %s with %s even when one identifier matches", async (userId, sessionId) => {
    expect((await start()).status).toBe(200);
    getSession.mockResolvedValue(session(userId, sessionId));
    expect(await (await check()).json()).toEqual(empty);
    for (const action of ["open", "remove"]) await refused(await POST(request({ action, id })), 404);
    await refused(await POST(request({ action: "stop" })), 404);
    await refused(await start(), 409);
    for (const fn of [inbox.open, inbox.remove, inbox.stop, inbox.dispose]) expect(fn).not.toHaveBeenCalled();
    expect(inbox.visit).toHaveBeenCalledOnce();
    expect(listen).toHaveBeenCalledOnce();
  },
);

it("binds the phone's liveness check to the original user and unexpired session", async () => {
  await start();
  getSession.mockResolvedValue(session("user-b", "session-b"));
  liveRows.mockResolvedValue([]);
  const stillLive = listen.mock.calls[0][1];
  expect(await stillLive()).toBe(false);
  const predicate = new PgDialect().sqlToQuery(liveRows.mock.lastCall![0]);
  expect(predicate.params).toEqual(["session-a", "user-a"]);
  expect(predicate.sql).toContain('"expires_at" > clock_timestamp()');
});

it("preserves another session's inbox when the database cannot confirm revocation", async () => {
  await start();
  getSession.mockResolvedValue(session("user-b", "session-b"));
  liveRows.mockRejectedValueOnce(new Error("private database details"));
  await refused(await start(), 503);
  expect(inbox.dispose).not.toHaveBeenCalled();
  expect(listen).toHaveBeenCalledOnce();
});

it("disposes a new receiver if the session has expired and allows a later retry", async () => {
  liveRows.mockResolvedValueOnce([]);
  await refused(await start(), 401);
  expect(inbox.dispose).toHaveBeenCalledOnce();
  expect(await (await check()).json()).toEqual(empty);
  expect((await start()).status).toBe(200);
});

it("does not publish a receiver after the initiating request disconnects", async () => {
  const controller = new AbortController();
  liveRows.mockImplementationOnce(async () => {
    controller.abort();
    return [{ id: "session-a" }];
  });
  await refused(await POST(request({ action: "start" }, controller.signal)), 401);
  expect(inbox.dispose).toHaveBeenCalledOnce();
  expect(await (await check()).json()).toEqual(empty);
});

it("blocks concurrent starts, then releases the receiver if the session lookup stalls", async () => {
  vi.useFakeTimers();
  let notify!: () => void, finish!: (rows: { id: string }[]) => void;
  const checking = new Promise<void>(resolve => { notify = resolve; });
  const stalled = new Promise<{ id: string }[]>(resolve => { finish = resolve; });
  liveRows.mockImplementationOnce(() => { notify(); return stalled; });
  const pending = start();
  await checking;
  await refused(await start(), 409);
  expect(listen).toHaveBeenCalledOnce();
  await vi.advanceTimersByTimeAsync(5000);
  await refused(await pending, 401);
  expect(inbox.dispose).toHaveBeenCalledOnce();
  finish([{ id: "session-a" }]);
  expect(await (await check()).json()).toEqual(empty);
  expect((await start()).status).toBe(200);
});
