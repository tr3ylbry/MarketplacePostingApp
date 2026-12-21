"use client";
import { useActionState } from "react";
import type { Inspection } from "./provider";

const creation = {
  "no-intent": "No offer creation was reserved.",
  unknown: "Creation was reserved. No offer ID was saved.",
  saved: "An offer ID was saved.",
};
const item = {
  absent: "No item found.",
  consistent: "Item details match the test draft.",
  different: "The item or its origin differs.",
};
const offer = {
  absent: "No offer found.",
  "unsafe-status": "The offer is not confirmed unpublished.",
  different: "The reference, origin or details differ.",
  candidate: "An unpublished candidate exists. Ownership is unproven.",
  known: "An unpublished offer matches the saved reference.",
};

export function InspectOffer({ inspect }: { inspect: () => Promise<Inspection | null> }) {
  const [result, action, pending] = useActionState(async () => inspect(), undefined);
  return <form action={action}>
    <button type="submit" disabled={pending}>Inspect test records</button>
    <div role="status">
      {pending ? "Inspecting…" : result === null ? "Review unavailable. Reload to check the current draft and session." :
        result && <>
          <p>At the last check</p>
          <ul>
            <li>{creation[result.creation]}</li>
            <li>{item[result.item]}</li>
            <li>{offer[result.offer]}</li>
          </ul>
          <p>This check cannot establish ownership or allow another write.</p>
        </>}
    </div>
  </form>;
}
