import { randomBytes } from "node:crypto";
import { callbackHeaders, handleEbayCallback } from "../../src/application/ebayCallback";
import { LOCAL_ORIGIN } from "../local-session";
import type { Actor } from "./journal";
import type { offerProbe } from "./workflow";
import { title } from "./contract";

const home = "/operator/offer";
const redirect = (location = home) => new Response(null, { status: 303, headers: { ...callbackHeaders, location } });
const refused = () => new Response("Stopped. Do not retry.", { status: 409, headers: callbackHeaders });
type Probe = ReturnType<typeof offerProbe>;
type ReadSession = (headers: Headers) => Promise<Actor | null>;

export function browser(probe: Probe, session: ReadSession, auth: (req: Request) => Promise<Response>) {
  const nonce = randomBytes(32).toString("hex");
  let signedOut = false;
  let loginStarted = false;
  let githubReturned = false;
  let linked: Actor | null = null;
  const form = (action: string, label: string) => `<form action="${home}/${action}" method="post">
    <input type="hidden" name="confirmation" value="${nonce}"><button>${label}</button></form>`;
  function page(actor: Actor | null) {
    const { phase, entries } = probe.report();
    const content = !actor ? (signedOut ? "Signed out." : loginStarted ? "Sign-in incomplete. Stop here." : form("login","Sign in with GitHub"))
      : phase === "ready" ? `<p>Use only your new, empty US test seller. The inventory operation can overwrite an existing item.
          One item and one unpublished offer may remain.</p>${form("authorize","Authorize the disposable eBay Sandbox seller")}`
      : phase === "armed" ? `<p>Seller checks passed. Confirm only if this account remains empty and exclusive.
          This checks inventory, writes one item, then creates and verifies one unpublished offer. No publication or cleanup.</p>
          ${form("confirm","Run once on the disposable seller")}`
      : phase === "observed" ? "Unpublished offer observed. No publication or ownership granted."
      : phase === "stopped" ? "Stopped. No retry. Test records may remain." : "Attempt in progress. Do not reload.";
    return new Response(`<!doctype html><html lang="en"><meta charset="utf-8">
      <meta name="viewport" content="width=device-width, initial-scale=1"><title>Disposable offer check</title>
      <main><h1>Unpublished offer · eBay Sandbox</h1><p>${title} · 1 item · US fixed price · no images</p>
      ${content}${actor ? `<pre>${JSON.stringify(entries,null,2)}</pre>${form("logout","Sign out and end attempt")}` : ""}
      </main></html>`, { headers: { ...callbackHeaders, "Content-Type": "text/html; charset=utf-8",
      // no-referrer makes Chromium send Origin: null for a form POST.
      // Keep the local Origin while suppressing cross-origin referrers.
      "Referrer-Policy": "same-origin",
      "Content-Security-Policy": "default-src 'none'; base-uri 'none'; frame-ancestors 'none'" } });
  }
  function authPost(path: string, headers: Headers, payload: object) {
    const h = new Headers(headers);
    h.set("content-type", "application/json");
    h.delete("content-length");
    return auth(new Request(LOCAL_ORIGIN + "/api/auth/" + path, { method: "POST", headers: h, body: JSON.stringify(payload) }));
  }
  function withCookies(response: Response, location = home) {
    const out = redirect(location);
    for (const cookie of response.headers.getSetCookie()) out.headers.append("set-cookie", cookie);
    return out;
  }

  return async (req: Request) => {
    try {
      const url = new URL(req.url), h = req.headers;
      if (url.origin !== LOCAL_ORIGIN || h.get("host") !== "127.0.0.1:3000" ||
          [...h.keys()].some(k => k === "forwarded" || k.startsWith("x-forwarded-"))) return refused();
      const path = url.pathname;
      if (req.method === "GET" && path === "/api/auth/callback/github" && loginStarted && !githubReturned) {
        githubReturned = true;
        const response = await auth(req);
        if (response.status !== 302 && response.status !== 303) throw Error();
        return withCookies(response);
      }
      if (req.method === "GET" && path === home && !url.search) {
        const actor = await session(h);
        if (linked && (!actor || actor.id !== linked.id || actor.ownerId !== linked.ownerId)) return refused();
        if (actor && !githubReturned) return refused();
        return page(actor);
      }
      if (req.method === "GET" && (path === "/api/integrations/ebay/callback" || path === "/api/integrations/ebay/declined")) {
        if (probe.report().phase !== "consent" || !linked) return refused();
        const actor = await session(h);
        if (!actor || actor.id !== linked.id || actor.ownerId !== linked.ownerId) throw Error();
        await handleEbayCallback(req, path.endsWith("/declined") ? "declined" : "callback", {
          origin: LOCAL_ORIGIN, session: async () => ({ owner: actor.ownerId, sessionId: actor.id }),
          async complete(_, __, state, code, denied) {
            if (denied) throw Error();
            await probe.callback(actor, state, code, req.signal);
          },
        });
        if (probe.report().phase === "consent") probe.halt();
        return redirect();
      }
      if (req.method !== "POST" || url.search || h.get("origin") !== LOCAL_ORIGIN ||
          h.get("sec-fetch-site") !== "same-origin" || h.get("content-type") !== "application/x-www-form-urlencoded" ||
          await req.text() !== "confirmation=" + nonce) return refused();
      if (path === home + "/login" && !loginStarted && !signedOut && !await session(h)) {
        loginStarted = true;
        const response = await authPost("sign-in/social", h, { provider: "github", callbackURL: LOCAL_ORIGIN + home });
        if (!response.ok) throw Error();
        const target = new URL((await response.json()).url);
        if (target.origin !== "https://github.com" || target.pathname !== "/login/oauth/authorize") throw Error();
        return withCookies(response, target.href);
      }
      const actor = await session(h);
      if (!actor || !githubReturned) throw Error();
      if (path === home + "/logout") {
        probe.halt();
        const response = await authPost("sign-out", h, {});
        if (!response.ok) throw Error();
        signedOut = true;
        linked = null;
        return withCookies(response);
      }
      if (path === home + "/authorize" && !linked) {
        linked = actor;
        const target = await probe.start(actor, req.signal);
        return target ? redirect(target) : refused();
      }
      if (path === home + "/confirm" && probe.report().phase === "armed") {
        await probe.confirm(actor, req.signal);
        return redirect();
      }
      return refused();
    } catch { probe.halt(); return refused(); }
  };
}
