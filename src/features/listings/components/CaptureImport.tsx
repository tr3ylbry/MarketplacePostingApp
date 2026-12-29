"use client";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { unpackPhotos } from "../../../../public/capture/packet.mjs";
import type { PhotoPack } from "./CaptureSelection";
import { PhoneInbox } from "./PhoneInbox";
import "./capture-import.css";

interface CaptureImportProps {
  onImport: (batch: PhotoPack) => void;
  onChanging: (busy: boolean) => void;
  disabled: boolean;
  existing?: boolean;
  phoneEnabled?: boolean;
}

export function CaptureImport({ onImport, onChanging, disabled, existing = false, phoneEnabled }: CaptureImportProps) {
  const helpId = useId();
  const input = useRef<HTMLInputElement>(null);
  const reading = useRef<AbortController | null>(null);
  const [status, setStatus] = useState<"initial" | "ready" | "reading" | "phone" | "failed">("initial");
  // Wait for hydration before accepting files. Ignore unfinished reads after navigation.
  useEffect(() => {
    setStatus("ready");
    return () => { reading.current?.abort(); };
  }, []);
  const blocked = disabled || status === "initial" || status === "reading" || status === "phone";
  useLayoutEffect(() => {
    if (status === "failed" && document.activeElement === document.body) input.current?.focus();
  }, [status]);

  // Lock both entry points synchronously, even before React disables the controls.
  async function run(work: (signal: AbortSignal) => Promise<PhotoPack | void>, source: "reading" | "phone" = "phone") {
    if (blocked || reading.current) return;
    const controller = new AbortController();
    reading.current = controller;
    setStatus(source);
    onChanging(true);
    try {
      const batch = await work(controller.signal);
      if (controller.signal.aborted) return;
      setStatus("ready");
      if (batch) onImport(batch);
    } catch {
      if (!controller.signal.aborted) setStatus("failed");
    } finally {
      if (!controller.signal.aborted) {
        reading.current = null;
        onChanging(false);
      }
    }
  }

  return <div className={existing ? "capture-import capture-recovery" : "capture-import panel"}>
    <div>
      {!existing && <h2>Start on your phone</h2>}
      <p id={helpId}>
        {existing ? <>Open your <strong>.lsphotos</strong> file and select only the missing photos to upload. Your listing title stays the same.</> : phoneEnabled ? <>
          Connect over Wi-Fi to get a QR code, or open a <strong>.lsphotos</strong> file sent by AirDrop.
        </> : <>
          Take photos in <a href="/capture/index.html" target="_blank" rel="noopener noreferrer">Capture<span className="sr-only"> (opens in a new tab)</span></a>,
          then transfer the <strong>.lsphotos</strong> file here by AirDrop or another file transfer. Your label and photos stay in this tab until you save.
        </>}
      </p>
      {status === "reading" && <p role="status">Opening photo pack…</p>}
      {status === "failed" && <p role="alert">Couldn’t open this photo pack. Choose a .lsphotos file or export a fresh copy from Capture.</p>}
    </div>
    <label className="secondary-button">
      Open photo pack
      <input ref={input} type="file" accept=".lsphotos" className="visually-hidden-file-input"
        aria-describedby={helpId} disabled={blocked} onChange={event => {
          const file = event.currentTarget.files?.[0];
          event.currentTarget.value = "";
          if (file) void run(() => unpackPhotos(file), "reading");
        }} />
    </label>
    {phoneEnabled && !existing && <PhoneInbox disabled={blocked} run={run} />}
  </div>;
}
