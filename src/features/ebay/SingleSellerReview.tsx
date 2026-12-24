"use client";

import { useRef, useState } from "react";
import type { SellerCommand, SellerStep } from "../../application/ebaySingleSellerReview";

const messages = {
  cancelled: "Review cancelled. No offer was requested.",
  blocked: "This review cannot continue. Check the saved history before doing anything else.",
  "needs-review": "An offer may exist. Do not create another. Check the saved history.",
  "reference-saved": "Offer reference saved. Verify the recorded offer separately. Nothing was published.",
  "observed-unpublished": "The recorded offer was unpublished when checked. Nothing was changed.",
};

// Offline acceptance only. No normal page or marketplace sender mounts this panel.
export function SingleSellerReview({ runAction }: {
  runAction: (command: SellerCommand) => Promise<SellerStep>;
}) {
  const [step, setStep] = useState<SellerStep>();
  const [checkedItem, setCheckedItem] = useState(false);
  const [exclusive, setExclusive] = useState(false);
  const [option, setOption] = useState("");
  const [busy, setBusy] = useState(false);
  const running = useRef(false);
  async function submit(command: SellerCommand) {
    if (running.current) return;
    running.current = true;
    setBusy(true);
    try { setStep(await runAction(command)); }
    catch { setStep({ action: "done", outcome: "needs-review" }); }
    finally { setBusy(false); running.current = false; }
  }
  return <section className="panel" aria-labelledby="existing-item-heading">
    <h2 id="existing-item-heading">Unpublished offer rehearsal</h2>
    <p>Simulated seller only. No eBay requests. This cannot change inventory or publish a listing.</p>
    <div role="status">{busy ? "Checking…" : step?.action === "done" ? messages[step.outcome] : null}</div>
    {!step && <button type="button" disabled={busy} onClick={() => submit({ action: "inspect" })}>
      Check for an existing item or saved offer
    </button>}
    {step && step.action !== "done" && <>
      <h3>{step.title}</h3>
      {step.action === "choose" ? <fieldset disabled={busy}>
        <legend>Choose one existing item with this exact title and one available unit</legend>
        <p>Check the SKU against your inventory. A matching title alone cannot identify the item.</p>
        {step.options.map(item => <label key={item.id}>
          <input type="radio" name="existing-item" checked={option === item.id} onChange={() => setOption(item.id)} />
          SKU <bdi>{item.sku}</bdi>
        </label>)}
      </fieldset> : <p>SKU {step.sku} · 1 unit · US fixed price · no price or photos supplied</p>}
      <p>Review expires at <time dateTime={step.expiresAt}>{step.expiresAt}</time>.</p>
      {step.action === "create" && step.itemCheck && <label>
        <input type="checkbox" checked={checkedItem} disabled={busy} onChange={e => setCheckedItem(e.target.checked)} />
        {step.itemCheck}
      </label>}
      {step.action === "create" && <label>
        <input type="checkbox" checked={exclusive} disabled={busy} onChange={e => setExclusive(e.target.checked)} />
        {step.confirmation}
      </label>}
      {step.action === "choose" ? <button type="button" disabled={busy || !option}
        onClick={() => submit({ action: "choose", ticket: step.ticket, option })}>Review selected item</button>
        : <button type="button" disabled={busy || (step.action === "create" && (!exclusive || (!!step.itemCheck && !checkedItem)))}
        onClick={() => submit(step.action === "create" && step.itemCheck
          ? { action: "attest", ticket: step.ticket, exclusive: true, checkedItem: true }
          : step.action === "create" ? { action: "create", ticket: step.ticket, exclusive: true }
          : { action: step.action, ticket: step.ticket })}>
        {step.action === "select" ? "Select this existing item" :
          step.action === "create" ? "Simulate creating one unpublished offer" : "Verify only the saved offer"}
      </button>}
      <button type="button" disabled={busy} onClick={() => submit({ action: "cancel", ticket: step.ticket })}>Cancel</button>
    </>}
  </section>;
}
