"use client";
import { useState, useTransition } from "react";
import { setManualPostAction } from "../../../app/listings/actions";
import type { ManualSite } from "../../../domain/marketplaceListing";

export type ManualEntry = {
  site: ManualSite;
  label: string;
  selected: boolean;
  markedAt?: string;
  missing: number;
  photos: number;
};

export function ManualPosts({ id, version, closed, entries }: {
  id: string; version: string; closed: boolean; entries: ManualEntry[];
}) {
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  function save({ site, markedAt }: ManualEntry) {
    if (pending) return;
    setError("");
    start(async () => {
      try {
        const result = await setManualPostAction(id, site, !markedAt, version);
        if (!result.ok) setError(result.error);
      } catch {
        setError("Could not confirm your note. Reload to check before trying again.");
      }
    });
  }

  return <section className="manual-posts" aria-labelledby="manual-heading">
    <h3 id="manual-heading">Manual posts</h3>
    <p>After posting on a site yourself, mark it here. These notes never post, remove or verify an ad.</p>
    {closed && entries.some(entry => entry.markedAt) &&
      <p className="notes-box">This listing is sold or archived locally. Check each marked site and remove any open ads there before clearing your notes.</p>}
    <ul>
      {entries.map(entry => {
        const { site, label, markedAt, selected, missing, photos } = entry;
        const action = markedAt ? "Clear note" : "Mark as posted";
        return <li key={site}>
          <div>
            <strong>{label}</strong>
            <div role="status">{markedAt ? <>Marked posted · <time dateTime={markedAt}>{new Date(markedAt).toUTCString()}</time></> : "No posting note"}</div>
            {!selected ? "No longer selected for previews" : !markedAt &&
              <div>{missing ? `${missing} ${missing === 1 ? "field" : "fields"} to review` : "Preview available"} · {photos} {photos === 1 ? "photo" : "photos"} in bundle</div>}
          </div>
          {(markedAt || !closed) && <button type="button" className="secondary-button"
            disabled={pending} aria-label={action + " · " + label} onClick={() => save(entry)}>{action}</button>}
        </li>;
      })}
    </ul>
    {pending && <p role="status">Saving local note…</p>}
    {error && <p role="alert">{error}</p>}
    {entries.some(entry => entry.selected) && <a href="#manual-preview">Review copy and photo order</a>}
  </section>;
}
