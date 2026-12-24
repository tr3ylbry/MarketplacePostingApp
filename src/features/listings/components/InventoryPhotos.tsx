"use client";

import Image from "next/image";
import { createContext, useContext, useState, type ReactNode } from "react";

const ShowPhotos = createContext(false);

// Full private originals can be large. Keep browsing free of storage reads by default.
export function InventoryPhotos({ children }: { children: ReactNode }) {
  const [show, setShow] = useState(false);
  return <ShowPhotos.Provider value={show}>
    <button className="secondary-button photo-switch" type="button" aria-pressed={show} onClick={() => setShow(!show)}>
      {show ? "Hide photos" : "Show photos"}
    </button>
    {children}
  </ShowPhotos.Provider>;
}

export function Cover({ listingId, imageId }: { listingId: string; imageId?: string | null }) {
  const show = useContext(ShowPhotos);
  const [failed, setFailed] = useState(false);
  if (!show) return null;
  return <div className="cover">
    {imageId && !failed
      ? <Image unoptimized loading="lazy" referrerPolicy="no-referrer" width={340} height={190}
          src={`/api/listings/${encodeURIComponent(listingId)}/images/${encodeURIComponent(imageId)}`}
          alt="" onError={() => setFailed(true)} />
      : imageId ? "Photo unavailable" : "No photo"}
  </div>;
}
