import { useLayoutEffect, useRef, useState } from "react";
import { parseListingAmount } from "../../../domain/money";
import type { Listing } from "../../../domain/listing";
import type { CreateListingInput } from "../listingFormInput";
import { toFormInput } from "../listingFormMapping";

type Field = keyof CreateListingInput;
function same(key: Field, left: CreateListingInput, right: CreateListingInput) {
  if (key === "price" || key === "purchasePrice" || key === "shippingRate") {
    // Enter can submit before blur. A formatting difference is not a conflict.
    return left[key] === right[key] || parseListingAmount(left[key]) === parseListingAmount(right[key]);
  }
  const a = left[key], b = right[key];
  return Array.isArray(a) ? Array.isArray(b) && a.length === b.length && a.every((v, i) => v === b[i]) : a === b;
}

function changedFields(base: Listing, latest: Listing) {
  const before = toFormInput(base), after = toFormInput(latest);
  return (Object.keys(before) as Field[]).filter(key => key !== "imageNames" && !same(key, before, after));
}

// A photo response contains the entire latest listing. Its version is safe
// for this editor only when the underlying non-photo fields still agree.
export function needsReview(base: Listing, latest: Listing) {
  return base.category !== latest.category || base.status !== latest.status ||
    changedFields(base, latest).length > 0;
}

function display(value: CreateListingInput[Field]) {
  return (Array.isArray(value) ? value.join(", ") : String(value)) || "(empty)";
}

export function ListingChanges({ base, latest, draft, apply, cancel }: {
  base: Listing; latest: Listing; draft: CreateListingInput;
  apply: (merged: CreateListingInput) => void; cancel: () => void;
}) {
  const heading = useRef<HTMLHeadingElement>(null);
  useLayoutEffect(() => { heading.current?.focus(); }, []);
  const [choices, setChoices] = useState<Partial<Record<Field, "mine" | "saved">>>({});
  const saved = toFormInput(latest), original = toFormInput(base);
  const changed = changedFields(base, latest);
  const conflicts = changed.filter(key => !same(key, draft, original) && !same(key, draft, saved));
  const complete = conflicts.every(key => choices[key]);
  function combine() {
    if (!complete) return;
    const merged = { ...draft, imageNames: saved.imageNames };
    for (const key of changed) {
      if (choices[key] !== "mine") Object.assign(merged, { [key]: saved[key] });
    }
    apply(merged);
  }
  return <section className="panel listing-changes" aria-labelledby="changes-heading">
    <h2 id="changes-heading" ref={heading} tabIndex={-1}>Review newer changes</h2>
    <p>Another save changed this listing. Your edits are still here. Keep the latest photos and saved fields you didn’t edit.
      {conflicts.length > 0 && " Choose a value for each field changed in both copies."}</p>
    {base.status !== latest.status && <p>Latest status: {latest.status}</p>}
    {base.category !== latest.category && <p>Latest category: {latest.category || "(empty)"}</p>}
    {changed.map(key => {
      const label = key === "selectedPlatforms" ? "Marketplaces" : key.replace(/([A-Z])/g, " $1").replace(/^./, c => c.toUpperCase());
      if (!conflicts.includes(key)) return <p key={key}><strong>{label}</strong> · {display(saved[key])}</p>;
      return <fieldset key={key} className="marketplace-preferences">
        <legend>{label}</legend>
        {(["mine", "saved"] as const).map(option => <label className="checkbox-row" key={option}>
          <input type="radio" name={key} checked={choices[key] === option}
            onChange={() => setChoices(previous => ({ ...previous, [key]: option }))} />
          <span>{option === "mine" ? "My edit" : "Latest saved"} · {display(option === "mine" ? draft[key] : saved[key])}</span>
        </label>)}
      </fieldset>;
    })}
    <p>Applying updates this editor only. Review the result and save separately.</p>
    <div className="modal-actions">
      <button className="primary-button" type="button" disabled={!complete} onClick={combine}>Apply to editor</button>
      <button className="secondary-button" type="button" onClick={cancel}>Keep editing without applying</button>
    </div>
  </section>;
}
