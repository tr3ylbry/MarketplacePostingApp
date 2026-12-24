"use client";

import { useState, type ReactNode } from "react";

export function InventoryFilters({ children, filtered }: { children: ReactNode; filtered: boolean }) {
  const [open, setOpen] = useState(filtered);
  return <div className="inventory-filters">
    <button type="button" className="secondary-button filter-toggle" aria-expanded={open}
      aria-controls="filter-fields" onClick={() => setOpen(!open)}>
      <svg width="18" height="18" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="2" aria-hidden="true">
        <circle cx="10" cy="10" r="7"/><path d="m15 15 6 6"/>
      </svg>
      {open ? "Hide search and filters" : "Search and filter"}
    </button>
    <div id="filter-fields">{children}</div>
  </div>;
}
