// @vitest-environment node
import { EventEmitter } from "node:events";
import { sendOnce, type Observation } from "../../scripts/offer-probe/transport";

const request = vi.hoisted(() => vi.fn());
vi.mock("node:https", () => ({ request }));

function start() {
  const req = Object.assign(new EventEmitter(), { end: vi.fn(), destroy: vi.fn() });
  request.mockReset().mockReturnValue(req);
  const controller = new AbortController();
  const observed: Observation = { dispatch: "not-started", status: null, settled: false };
  const promise = sendOnce({ method: "GET", path: "/sell/inventory/v1/offer/123", headers: {} }, controller.signal, observed);
  const response = Object.assign(new EventEmitter(), {
    headers: { "content-type":"application/json" } as Record<string,string>,
    headersDistinct: {} as Record<string,string[]>, statusCode: 200, complete: true,
  });
  req.emit("finish");
  return { req, observed, promise, response, controller };
}

it("uses a single fixed Sandbox destination and waits for close before settling", async () => {
  const { req, observed, promise, response } = start();
  expect(request).toHaveBeenCalledWith(expect.objectContaining({
    hostname:"api.sandbox.ebay.com",port:443,agent:false,rejectUnauthorized:true,method:"GET",maxHeaderSize:16384,
  }));
  req.emit("response",response);
  response.emit("data",Buffer.alloc(65536));
  response.emit("end");
  expect(observed.settled).toBe(false);
  req.emit("close");
  expect((await promise).bytes).toHaveLength(65536);
  expect(observed).toEqual({status:200,dispatch:"sent",settled:true});
  expect(request).toHaveBeenCalledTimes(1);
});

it.each(["redirect","oversize","duplicate","encoding","cancelled","incomplete"])("refuses %s without a second dispatch", async kind => {
  const { req, observed, promise, response, controller } = start();
  if (kind === "redirect") { response.statusCode=307; response.headers.location="ignored"; }
  if (kind === "encoding") response.headers["content-encoding"]="gzip";
  if (kind === "duplicate") response.headersDistinct["content-type"]=["one","two"];
  if (kind === "incomplete") response.complete=false;
  req.emit("response",response);
  if (kind === "cancelled") controller.abort();
  response.emit("data",Buffer.alloc(kind === "oversize" ? 65537 : 4));
  response.emit("end");
  req.emit("close");
  await expect(promise).rejects.toThrow();
  expect(observed).toEqual({dispatch:"sent", status:response.statusCode, settled:true});
  expect(request).toHaveBeenCalledTimes(1);
});
