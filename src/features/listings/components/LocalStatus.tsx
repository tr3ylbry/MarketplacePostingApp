"use client";
import { useState, useTransition } from "react";
import { isClosedListing, listingStatusSchema, type ListingStatus } from "../../../domain/listing";
import { changeListingStatusAction } from "../../../app/listings/actions";

export function LocalStatus({ id, status, version }: { id: string; status: ListingStatus; version: string }) {
  const [choice, setChoice] = useState<ListingStatus>(status);
  const [pending, start] = useTransition();
  const [error, setError] = useState("");
  function save() {
    if (pending || choice === status) return;
    setError("");
    start(async () => {
      try {
        const result = await changeListingStatusAction(id, choice, version);
        if (!result.ok) setError(result.error);
      } catch {
        setError("Status could not be confirmed. Reload to check the saved listing.");
      }
    });
  }
  return <section className="detail-status" aria-label="Local inventory status">
    <p role="status">{pending ? "Saving status…" : `Saved local status: ${status}`}</p>
    <div className="inventory-search">
      <label>Local status
        <select disabled={pending} value={choice} onChange={event => setChoice(listingStatusSchema.parse(event.target.value))}>
          {listingStatusSchema.options.map(value => <option key={value} value={value}>{value}</option>)}
        </select>
      </label>
      <button className="secondary-button" type="button" disabled={pending || status === choice} onClick={save}>Save local status</button>
    </div>
    <p>This tracks your inventory only. It never publishes, ends or removes a marketplace listing.
      {isClosedListing(choice) ? " Check any open marketplace listings separately." : ""}</p>
    {error && <p role="alert">{error}</p>}
  </section>;
}
