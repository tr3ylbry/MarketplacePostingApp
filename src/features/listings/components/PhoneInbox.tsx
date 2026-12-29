"use client";
import { useCallback, useEffect, useLayoutEffect, useRef, useState } from "react";
import { unpackPhotos } from "../../../../public/capture/packet.mjs";
import { PhotoError } from "../photoError";
import type { PhotoPack } from "./CaptureSelection";
import "./phone-inbox.css";

interface ReceivedPack {
  id: string;
  label: string;
  count: number;
  opened: boolean;
}

interface Inbox {
  active: boolean;
  paired: boolean;
  expiresAt?: number;
  qr?: string;
  items: ReceivedPack[];
}

type InboxCommand = { action: "start" | "status" | "stop" } | { action: "remove"; id: string };
type Command = InboxCommand | { action: "open" | "save"; id: string };
class Unavailable extends PhotoError {}
const pollInterval = 4_000;

async function request<T>(command: Command, signal: AbortSignal, read: (response: Response) => Promise<T>) {
  const controller = new AbortController();
  const abort = () => controller.abort();
  signal.throwIfAborted();
  signal.addEventListener("abort", abort, { once: true });
  const deadline = setTimeout(abort, command.action === "open" || command.action === "save" ? 60_000 : 15_000);
  try {
    const response = await fetch("/api/listings/capture", {
      method: "POST", credentials: "same-origin", redirect: "error", cache: "no-store",
      headers: { "Content-Type": "application/json" }, body: JSON.stringify(command), signal: controller.signal,
    });
    controller.signal.throwIfAborted();
    if (response.status === 403 || response.status === 401) {
      throw new Unavailable("Open the local editor on this Mac and sign in again to use phone transfer.");
    }
    if (response.status === 404 && !("id" in command)) {
      throw new Unavailable("Phone transfer is unavailable on this Mac. You can still use AirDrop.");
    }
    if (response.status === 409 && command.action === "start") {
      throw new PhotoError("A phone transfer is already in use. Refresh the inbox or stop the other transfer first.");
    }
    if (response.status === 409 || response.status === 410 || response.status === 404) {
      throw new Unavailable("The inbox changed or the pack expired. Refresh the inbox before trying again.");
    }
    if (!response.ok) throw new Error();
    const result = await read(response);
    controller.signal.throwIfAborted();
    return result;
  } finally {
    clearTimeout(deadline);
    signal.removeEventListener("abort", abort);
  }
}

function updateInbox(command: InboxCommand, signal: AbortSignal) {
  return request(command, signal, async response => {
    const data: Inbox = await response.json();
    if (typeof data?.active !== "boolean" || typeof data.paired !== "boolean" ||
        !Array.isArray(data.items) || data.items.length > 10 ||
        !data.items.every(item => typeof item?.id === "string" && typeof item.label === "string" &&
          Number.isSafeInteger(item.count) && typeof item.opened === "boolean") ||
        (data.expiresAt !== undefined && !Number.isSafeInteger(data.expiresAt))) throw new Error();
    // Only a fresh pairing response can supply an image. Never load a remote URL.
    if (command.action !== "start" || !data.active || data.paired ||
        typeof data.qr !== "string" || !/^data:image\/(png|gif);base64,[a-zA-Z0-9+/]+=*$/.test(data.qr)) {
      delete data.qr;
    }
    return data;
  });
}

const progress = {
  start: "Starting phone transfer…", stop: "Stopping phone transfer…",
  open: "Opening photo pack…", save: "Preparing file…", remove: "Removing photo pack…",
};

const failures = {
  status: "Couldn’t check the phone inbox. Try again or use AirDrop.",
  start: "Couldn’t start phone transfer. Check your private Wi-Fi and local certificate setup, then refresh the inbox.",
  stop: "Couldn’t confirm that receiving stopped. Refresh the inbox to check.",
  open: "Couldn’t open this pack. Send a fresh copy or use AirDrop.",
  save: "Couldn’t prepare this file. Try again or use AirDrop.",
  remove: "Couldn’t confirm removal. Refresh the inbox to check.",
};

interface PhoneInboxProps {
  disabled: boolean;
  run: (work: (signal: AbortSignal) => Promise<PhotoPack | void>) => void;
}

export function PhoneInbox({ disabled, run }: PhoneInboxProps) {
  const [inbox, setInbox] = useState<Inbox | null>(null);
  const [notice, setNotice] = useState("");
  const [error, setError] = useState("");
  const [statusError, setStatusError] = useState("");
  const [visibility, setVisibility] = useState({ hidden: true, checking: true });
  const poll = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const restoreFocus = useRef(false);

  // A status request also keeps the receiver alive. Cancel it immediately when
  // hidden and require a new snapshot before showing the code or packs again.
  const refresh = useCallback(() => {
    poll.current?.abort();
    setVisibility({ hidden: document.visibilityState !== "visible", checking: true });
    setNotice("");
    setError("");
  }, []);

  useEffect(() => {
    document.addEventListener("visibilitychange", refresh);
    refresh();
    return () => document.removeEventListener("visibilitychange", refresh);
  }, [refresh]);

  useLayoutEffect(() => {
    if (disabled || visibility.checking || !restoreFocus.current) return;
    restoreFocus.current = false;
    if (document.activeElement === document.body) heading.current?.focus();
  }, [disabled, visibility.checking]);

  useEffect(() => {
    if (disabled || visibility.hidden || document.visibilityState !== "visible") return;
    if (!visibility.checking && !inbox?.active && !inbox?.items.length) return;
    const controller = new AbortController();
    poll.current = controller;
    let timer: ReturnType<typeof setTimeout>;
    async function check() {
      try {
        const next = await updateInbox({ action: "status" }, controller.signal);
        if (controller.signal.aborted) return;
        // Keep the one-time code only while waiting for that same session.
        if (next.active && !next.paired && next.expiresAt && next.expiresAt > Date.now() &&
            next.expiresAt === inbox?.expiresAt) next.qr = inbox.qr;
        if (inbox?.active && !next.active) setNotice("Receiving ended.");
        if (inbox?.items.length && !next.items.length) setNotice("The temporary inbox is empty.");
        setInbox(next);
        setStatusError("");
      } catch (cause) {
        if (controller.signal.aborted) return;
        setStatusError(cause instanceof PhotoError ? cause.message : failures.status);
        if (cause instanceof Unavailable) {
          setInbox(null);
          setNotice("");
        } else if (inbox?.active && !visibility.checking) timer = setTimeout(check, pollInterval);
      } finally {
        if (visibility.checking && !controller.signal.aborted) setVisibility({ hidden: false, checking: false });
      }
    }
    if (visibility.checking) void check();
    else if (inbox?.active) timer = setTimeout(check, pollInterval);
    else if (inbox?.expiresAt && !statusError) {
      // Once stopped, check again only when these temporary copies expire.
      timer = setTimeout(refresh, Math.max(pollInterval, inbox.expiresAt - Date.now() + 100));
    }
    return () => { clearTimeout(timer); controller.abort(); };
  }, [disabled, inbox, refresh, statusError, visibility]);

  function perform(...[action, item]: ["start" | "stop"] | ["open" | "save" | "remove", ReceivedPack]) {
    if (disabled || visibility.checking || document.visibilityState !== "visible") return;
    if (action === "remove" && !window.confirm(
      `Remove “${item.label}” from the phone inbox? Keep another copy first. This cannot be undone.`
    )) return;
    if (action === "open" && item.opened && !window.confirm(
      `“${item.label}” was opened before. Check inventory to avoid a duplicate listing. Open again?`
    )) return;
    run(async signal => {
      poll.current?.abort();
      setError("");
      setNotice(progress[action]);
      restoreFocus.current = true;
      try {
        if (action === "open" || action === "save") {
          if (!inbox) return;
          const { bytes, context } = await request({ action, id: item.id }, signal, async response => ({
            bytes: await response.arrayBuffer(), context: response.headers.get("X-Photo-Context"),
          }));
          signal.throwIfAborted();
          const file = new File([bytes], `listing-${Date.now()}.lsphotos`, { type: "application/octet-stream" });
          const batch = await unpackPhotos(file);
          signal.throwIfAborted();
          if (batch.label !== item.label || batch.files.length !== item.count) {
            throw new PhotoError("This pack doesn’t match the inbox. Refresh the inbox before trying again.");
          }
          if (action === "open") {
            if (!context || !/^[0-9a-f]{64}$/.test(context)) throw new Error("Session check unavailable.");
            setInbox({ ...inbox, items: inbox.items.map(pack => pack.id === item.id ? { ...pack, opened: true } : pack) });
            setNotice("");
            return { ...batch, photoContext: context };
          }
          const { initiateBundleDownload } = await import("../photoBundleDownload");
          initiateBundleDownload(file, file.name, signal, () => {});
          setNotice("Download requested. Check your .lsphotos file before removing this pack.");
          return;
        }
        const next = await updateInbox(action === "remove" ? { action, id: item.id } : { action }, signal);
        signal.throwIfAborted();
        setInbox(next);
        setStatusError("");
        setNotice(action === "remove" ? "Pack removed from this inbox." : action === "stop" ? "Receiving stopped." : "");
      } catch (cause) {
        if (signal.aborted) return;
        if (cause instanceof Unavailable) {
          setInbox(null);
          setStatusError(cause.message);
        } else setError(cause instanceof PhotoError ? cause.message : failures[action]);
        setNotice("");
      }
    });
  }

  if (visibility.hidden) return null;
  if (visibility.checking) return <section className="phone-inbox" aria-label="Phone inbox">
    <p role="status">Checking phone inbox…</p>
  </section>;
  // Never show stale labels or an old pairing code after losing contact.
  const items = statusError ? [] : inbox?.items ?? [];
  const active = inbox?.active;
  const awaiting = active && !inbox.paired;
  const qr = awaiting && !statusError && !error && !disabled ? inbox.qr : undefined;
  const expiry = inbox?.expiresAt && new Date(inbox.expiresAt).toLocaleTimeString();
  const connection = statusError ? "Connection unknown." : awaiting ? "Waiting for a phone." :
    active ? "Phone connected." : items.length ? "Receiving stopped." : "Connect one phone on your own trusted Wi-Fi.";
  return <section className="phone-inbox" aria-label="Phone inbox">
    <div className="phone-row">
      {qr && <img src={qr} alt="Scan to connect your phone" width="224" height="224" draggable={false} />}
      <div className="phone-summary">
        <h3 tabIndex={-1} ref={heading}>{active || items.length ? "Phone inbox" : "Transfer over Wi-Fi"}</h3>
        <p role="status">
          {notice || connection}
          {items.length > 0 && ` ${items.length} ${items.length === 1 ? "pack" : "packs"} in this inbox.`}
        </p>
        {qr ? <p>Scan with your phone’s camera{expiry ? ` before ${expiry}` : " within two minutes"}.
          Keep the code private. Never bypass certificate warnings.</p> :
          awaiting && !statusError && !disabled ? <p>To see a new code, stop receiving, then connect again.</p> : null}
        {active && inbox.paired && !statusError && <p>Choose <strong>Send to Mac</strong> on your phone. Limit of 10 packs or 150 MiB.</p>}
        {active && <p>Keep this panel visible while receiving. Receiving stops after two minutes away.</p>}
        {!active && !!items.length && <p>Remove all packs before connecting another phone.</p>}
      </div>
      {active ? <button className="secondary-button" type="button" disabled={disabled}
        onClick={() => perform("stop")}>Stop receiving</button> :
        inbox && !items.length && !statusError ? <button className="secondary-button" type="button" disabled={disabled}
          onClick={() => perform("start")}>Connect phone</button> : null}
    </div>
    {(error || statusError) && <div className="phone-row">
      <p role="alert">{error || statusError}</p>
      <button className="secondary-button" type="button" disabled={disabled} onClick={() => {
        restoreFocus.current = true;
        refresh();
      }}>Refresh inbox</button>
    </div>}
    <p>Phone transfers stay on this Mac. Saving a listing uploads your selected photos to private storage in the cloud.</p>
    {!!items.length && <>
      <p>These copies are temporary{expiry ? ` and expire at ${expiry}` : ""}. Opening a pack doesn’t save a listing.
        {items.length > 1 && " Return to New listing for the other packs."} Keep a copy until you check the saved photos.
        Files may contain location data.</p>
      <ul>{items.map(item => <li className="phone-row" key={item.id}>
        <div className="phone-summary">
          <strong dir="auto">{item.label}</strong>
          <p>{item.count} {item.count === 1 ? "photo" : "photos"} · {item.opened ? "Previously opened" : "Received"}</p>
        </div>
        <button className="primary-button" type="button" disabled={disabled} onClick={() => perform("open", item)}>
          {item.opened ? "Open again" : "Open"}<span className="sr-only"> {item.label}</span>
        </button>
        <button className="secondary-button" type="button" disabled={disabled} onClick={() => perform("save", item)}>
          Save file<span className="sr-only"> {item.label}</span>
        </button>
        <button className="danger-button" type="button" disabled={disabled} onClick={() => perform("remove", item)}>
          Remove<span className="sr-only"> {item.label}</span>
        </button>
      </li>)}</ul>
    </>}
  </section>;
}
