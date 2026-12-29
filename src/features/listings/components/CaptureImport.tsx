"use client";
import { useEffect, useId, useLayoutEffect, useRef, useState } from "react";
import { unpackPhotos } from "../../../../public/capture/packet.mjs";
import "./capture-import.css";

interface CaptureImportProps {
  onImport: (batch: { label: string; files: File[] }) => void;
  onChanging: (busy: boolean) => void;
  disabled: boolean;
  existing?: boolean;
}

export function CaptureImport({ onImport, onChanging, disabled, existing = false }: CaptureImportProps) {
  const helpId = useId();
  const input = useRef<HTMLInputElement>(null);
  const reading = useRef(false);
  const [status, setStatus] = useState<"initial" | "ready" | "reading" | "failed">("initial");
  // Wait for hydration before accepting files. Ignore unfinished reads after navigation.
  useEffect(() => {
    setStatus("ready");
    return () => { reading.current = false; };
  }, []);
  const blocked = disabled || status === "initial" || status === "reading";
  useLayoutEffect(() => {
    if (status === "failed" && document.activeElement === document.body) input.current?.focus();
  }, [status]);

  async function openPack(file: File | undefined) {
    if (!file || blocked || reading.current) return;
    reading.current = true;
    setStatus("reading");
    onChanging(true);
    try {
      const batch = await unpackPhotos(file);
      if (!reading.current) return;
      setStatus("ready");
      onImport(batch);
    } catch {
      if (reading.current) setStatus("failed");
    } finally {
      if (reading.current) {
        reading.current = false;
        onChanging(false);
      }
    }
  }

  return <div className={existing ? "capture-import capture-recovery" : "capture-import panel"}>
    <div>
      {!existing && <h2>Start on your phone</h2>}
      <p id={helpId}>
        {existing ? <>Open your <strong>.lsphotos</strong> file and select only the missing photos to upload. Your listing title stays the same.</> : <>
          Take photos in <a href="/capture/index.html" target="_blank" rel="noopener noreferrer">Capture<span className="sr-only"> (opens in a new tab)</span></a>,
          then transfer the <strong>.lsphotos</strong> file here. Your label and photos stay in this tab until you save.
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
          void openPack(file);
        }} />
    </label>
  </div>;
}
