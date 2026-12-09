import "server-only";
import { ebayRuntime } from "@ebay-runtime";
import { localImageOperatorCallback } from "../../../scripts/local-image-operator-runtime";
import { callbackHeaders, handleEbayCallback } from "../../application/ebayCallback";
import { observeUnbound } from "../../application/ebayCallbackObservation";
import { ebayService } from "../../application/ebayServer";
import { ebaySession } from "../../auth/ebaySession";
import { openEbayCallbackObservation } from "./callbackDiagnostic";

export async function serveEbayCallback(request: Request, path: "callback" | "declined") {
  const observation = openEbayCallbackObservation();
  observeUnbound(observation, path === "callback" ? "accepted-route-entered" : "declined-route-entered");
  try {
    const operator = await localImageOperatorCallback(request, path, process.env, observation);
    if (operator) return operator;
    const { config } = ebayRuntime();
    return await handleEbayCallback(request, path, {
      origin: config.origin, session: ebaySession, observation,
      complete: (owner, session, state, code, denied) => ebayService().complete(owner, session, state, code, denied, observation),
    });
  } catch {
    observeUnbound(observation, "routing-unavailable");
    return new Response("eBay callback unavailable.", { status: 503, headers: callbackHeaders });
  }
}
