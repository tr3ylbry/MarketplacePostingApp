import { request } from "node:https";
import type { Call, Reply } from "./contract";

export interface Observation { dispatch: "not-started" | "uncertain" | "sent"; status: number | null; settled: boolean }
export type Send = (call: Call, signal: AbortSignal, observation: Observation) => Promise<Reply>;

// A single native request. No fetch redirects, pooled connection retries,
// transparent decoding, proxy, cookie jar or caller-selected destination.
export const sendOnce: Send = (call, signal, observed) => new Promise((resolve, reject) => {
  signal.throwIfAborted();
  observed.dispatch = "uncertain";
  const req = request({
    hostname: "api.sandbox.ebay.com", port: 443, method: call.method, path: call.path,
    headers: { ...call.headers, "Accept-Encoding": "identity" },
    agent: false, family: 4, rejectUnauthorized: true, signal, maxHeaderSize: 16_384,
  });
  req.maxHeadersCount = 0;
  let reply: Reply | undefined;
  let failed = false;
  const fail = () => { failed = true; req.destroy(); };
  req.on("error", fail);
  req.on("finish", () => { observed.dispatch = "sent"; });
  req.on("upgrade", (_, socket) => { socket.destroy(); fail(); });
  req.on("information", fail);
  req.once("response", response => {
    observed.status = response.statusCode ?? null;
    response.on("error", fail);
    const headers = response.headersDistinct;
    if (Object.values(headers).some(values => values && values.length !== 1) ||
        response.headers.location && response.statusCode !== 201 ||
        (response.headers["content-encoding"] ?? "identity") !== "identity" ||
        Number(response.headers["content-length"] ?? 0) > 65536) return fail();
    const parts: Buffer[] = [];
    let size = 0;
    response.on("data", (chunk: Buffer) => {
      size += chunk.length;
      if (size > 65536) return fail();
      parts.push(chunk);
    });
    response.on("end", () => {
      if (response.complete && observed.status) reply = { status: observed.status,
        mime: response.headers["content-type"] ?? "", bytes: Buffer.concat(parts) };
    });
  });
  req.once("close", () => {
    observed.settled = true;
    if (failed || !reply || signal.aborted) reject(Error("Request stopped."));
    else resolve(reply);
  });
  req.end(call.body);
});
