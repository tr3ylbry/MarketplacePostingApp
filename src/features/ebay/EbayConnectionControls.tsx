"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import { beginExistingOfferAuthorization, beginEbayAuthorization, beginEbayReadinessAuthorization, disconnectEbay, renewEbayAuthorization } from "../../app/settings/integrations/ebay/actions";
export function EbayConnectionControls({ connected, readinessAuthorized = false, offerApprovalAvailable, offerAuthorized }: {
  connected: boolean; readinessAuthorized?: boolean; offerApprovalAvailable?: boolean; offerAuthorized?: boolean;
}) {
  const [confirmed, setConfirmed] = useState(false);
  const [busy, start] = useTransition(), [message, setMessage] = useState(""); const router = useRouter();
  return <>
    {connected && offerApprovalAvailable && !offerAuthorized && <fieldset disabled={busy}>
      <legend>Existing inventory and unpublished offers</legend>
      <p>Use only the verified seller shown above. This replaces the current permissions after a successful connection.
        eBay permits reading account settings and managing inventory and offers. This app cannot send or publish an offer.</p>
      <label><input type="checkbox" checked={confirmed} onChange={e => setConfirmed(e.target.checked)} />
        I want to replace this seller’s permissions.</label>
      <button type="button" disabled={!confirmed || busy} onClick={() => start(async () => {
        try {
          const result = await beginExistingOfferAuthorization(confirmed);
          if (result.ok) window.location.assign(result.url);
          else setMessage(result.error);
        } catch { setMessage("Authorization could not be started."); }
      })}>Authorize existing inventory access</button>
    </fieldset>}
    {!offerAuthorized && <button disabled={busy} onClick={() => start(async () => {
    try { const result = await beginEbayAuthorization(); if (result.ok) window.location.assign(result.url); else setMessage(result.error); }
    catch { setMessage("Authorization could not be started."); }
  })}>{connected ? "Reconnect eBay Sandbox" : "Connect eBay Sandbox"}</button>}
    {connected && !offerAuthorized && !readinessAuthorized ? <div id="readiness-permissions">
      <p>Seller checks need your permission to read account settings, business policies and inventory locations. Your existing connection remains available until authorization succeeds. No write permission is requested.</p>
      <button disabled={busy} onClick={() => start(async () => {
        try { const result = await beginEbayReadinessAuthorization(); if (result.ok) window.location.assign(result.url); else setMessage(result.error); }
        catch { setMessage("Additional authorization could not be started."); }
      })}>Authorize read-only seller checks</button>
    </div> : null}
    {connected ? <>{!offerAuthorized && <button disabled={busy} onClick={() => start(async () => {
      try { const r = await renewEbayAuthorization(); setMessage(r.ok ? "Authorization checked." : r.error); router.refresh(); } catch { setMessage("Authorization check failed."); }
    })}>Check eBay authorization</button>}<button disabled={busy} onClick={() => start(async () => {
      try { const r = await disconnectEbay(); setMessage(r.ok ? "Disconnected locally." : r.error); router.refresh(); } catch { setMessage("Disconnection could not be confirmed."); }
    })}>Disconnect eBay</button></> : null}
    <p>Disconnect removes the stored tokens and invalidates pending requests. Revoke provider authorization separately on eBay if needed.</p><p role="status">{message}</p></>;
}
