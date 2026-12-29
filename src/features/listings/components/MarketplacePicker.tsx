"use client";
import { useState } from "react";
import type { PlatformSiteKey } from "../../../domain/listing";

interface MarketplacePickerProps {
  selectedPlatforms: PlatformSiteKey[];
  disabled?: boolean;
  onToggle: (platform: PlatformSiteKey) => void;
  onContinue: () => void;
}

export const marketplaceTiles: Array<{
  key: PlatformSiteKey;
  label: string;
  iconPath: string;
}> = [
  { key: "craigslist", label: "Craigslist", iconPath: "/marketplace-icons/craigslist-tile.png" },
  { key: "ebay", label: "eBay", iconPath: "/marketplace-icons/ebay-tile.png" },
  {
    key: "facebook-marketplace",
    label: "Facebook Marketplace",
    iconPath: "/marketplace-icons/facebook-marketplace-tile.png",
  },
  { key: "offerup", label: "OfferUp", iconPath: "/marketplace-icons/offerup-tile.png" },
  { key: "reverb", label: "Reverb", iconPath: "/marketplace-icons/reverb-tile.png" },
];

function MarketplaceIcon({ iconPath, label }: { iconPath: string; label: string }) {
  const [hasError, setHasError] = useState(false);

  if (hasError) {
    return <span className="marketplace-mark">{label.slice(0, 1)}</span>;
  }

  return (
    <img
      alt={`${label} logo`}
      className="marketplace-icon"
      onError={() => setHasError(true)}
      src={iconPath}
    />
  );
}

export function MarketplacePicker({
  selectedPlatforms,
  disabled = false,
  onToggle,
  onContinue,
}: MarketplacePickerProps) {
  return (
    <section className="panel">
      <div className="panel-header">
        <div>
          <p className="panel-kicker">New listing</p>
          <h2>Where do you plan to sell?</h2>
        </div>
      </div>

      <p>Choose one or more sites for tailored previews. You can change them later. Nothing is posted here.</p>
      <div className="marketplace-grid">
        {marketplaceTiles.map((tile) => {
          const isSelected = selectedPlatforms.includes(tile.key);

          return (
            <button
              aria-pressed={isSelected}
              className={`marketplace-tile ${isSelected ? "selected" : ""}`}
              key={tile.key}
              onClick={() => onToggle(tile.key)}
              type="button"
            >
              <div className="marketplace-icon-shell" aria-hidden="true">
                <MarketplaceIcon iconPath={tile.iconPath} label={tile.label} />
              </div>
              <span className="marketplace-label">{tile.label}</span>
            </button>
          );
        })}
      </div>

      <div className="picker-actions">
        <span role="status">{selectedPlatforms.length ? selectedPlatforms.length + " selected" : "Select a site to continue"}</span>
        <button
          className="primary-button"
          disabled={disabled || selectedPlatforms.length === 0}
          onClick={onContinue}
          type="button"
        >
          Continue
        </button>
      </div>
    </section>
  );
}
