"use client";

import Link from "next/link";
import { usePathname } from "next/navigation";

const links = [
  ["/listings", "Inventory", "M3 3h7v7H3z M14 3h7v7h-7z M3 14h7v7H3z M14 14h7v7h-7z"],
  ["/listings/new", "New listing", "M12 5v14M5 12h14"],
  ["/settings/integrations/ebay", "eBay", "M4 10v10h16V10M2 10l3-7h14l3 7q-2 4-5 0-2 4-5 0-2 4-5 0-2 4-5 0M9 20v-5h6v5"],
  ["/settings/integrations/reverb", "Reverb", "M3 10v4M7 6v12M12 3v18M17 7v10M21 10v4"],
];

export function StudioNav() {
  const path = usePathname();
  return <nav className="studio-nav" aria-label="Main navigation">
    <div className="wordmark">
      <svg width="34" height="34" viewBox="0 0 32 32" fill="none" aria-hidden="true">
        <path d="M2 20L16 28L30 20M2 14L16 22L30 14" stroke="currentColor" strokeWidth="3"/>
        <path d="M2 8L16 0L30 8L16 16Z" fill="currentColor"/>
      </svg>Listing Studio
    </div>
    {links.map(([href, label, icon], index) => <div key={href}>
      {index === 0 && <span>Workspace</span>}
      {index === 2 && <span>Connections</span>}
      <Link href={href} prefetch={false} aria-current={path === href ? "page" : undefined}>
        <svg width="20" height="20" viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth="1.8" strokeLinecap="round" strokeLinejoin="round" aria-hidden="true"><path d={icon}/></svg>
        {label}
      </Link>
    </div>)}
    <small>Marketplace Posting Assistant</small>
  </nav>;
}
