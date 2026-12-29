"use client";
import { useRouter } from "next/navigation";
import { useState } from "react";
import { deleteListingAction } from "../../../app/listings/actions";

export const deleteListingPrompt = "Delete this local listing and its private photos? Marketplace drafts and listings will remain. Check them first because local links will be lost.";

export function DeleteListingButton({ id, version, stayOnPage = false }: { id: string; version: string; stayOnPage?: boolean }) {
  const router = useRouter();
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);
  async function remove() {
    if (!window.confirm(deleteListingPrompt)) return;
    setPending(true); setError(null);
    try {
      const result = await deleteListingAction(id, version);
      if (!result.ok) { setError(result.error); return; }
      if (!stayOnPage) router.push("/listings");
      router.refresh();
    } catch { setError("Deletion unconfirmed. Check inventory before trying again."); }
    finally { setPending(false); }
  }
  return <><button className="danger-button" type="button" disabled={pending} onClick={remove}>{pending ? "Deleting…" : "Delete"}</button>{error ? <p role="alert">{error}</p> : null}</>;
}
