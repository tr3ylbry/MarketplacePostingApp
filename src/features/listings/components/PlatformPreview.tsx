"use client";
import { useEffect, useRef, useState } from "react";
import type { Listing, PlatformSiteKey } from "../../../domain/listing";
import { previewMappers as adapters } from "../../../platforms";
import "./preview.css";

interface PlatformPreviewProps {
  listing: Listing | null;
  onBack?: () => void;
}

const platformSiteMeta: Record<
  PlatformSiteKey,
  {
    fallbackClassName?: string;
    iconPath: string;
    label: string;
    shortLabel: string;
    url: string;
  }
> = {
  ebay: {
    fallbackClassName: "site-link-fallback-ebay",
    iconPath: "/marketplace-icons/ebay-tile.png",
    label: "eBay",
    shortLabel: "eB",
    url: "https://www.ebay.com",
  },
  offerup: {
    fallbackClassName: "site-link-fallback-offerup",
    iconPath: "/marketplace-icons/offerup-tile.png",
    label: "OfferUp",
    shortLabel: "OU",
    url: "https://offerup.com",
  },
  "facebook-marketplace": {
    fallbackClassName: "site-link-fallback-facebook",
    iconPath: "/marketplace-icons/facebook-marketplace-tile.png",
    label: "Facebook Marketplace",
    shortLabel: "FB",
    url: "https://www.facebook.com/marketplace",
  },
  craigslist: {
    fallbackClassName: "site-link-fallback-craigslist",
    iconPath: "/marketplace-icons/craigslist-tile.png",
    label: "Craigslist",
    shortLabel: "CL",
    url: "https://www.craigslist.org",
  },
  reverb: {
    fallbackClassName: "site-link-fallback-reverb",
    iconPath: "/marketplace-icons/reverb-tile.png",
    label: "Reverb",
    shortLabel: "RV",
    url: "https://reverb.com",
  },
};

function SiteLink({ site }: { site: PlatformSiteKey }) {
  const meta = platformSiteMeta[site];
  const [iconMissing, setIconMissing] = useState(false);

  return (
    <a
      className="site-link-heading"
      href={meta.url}
      rel="noreferrer"
      target="_blank"
    >
      <span className="site-link-mark" aria-hidden="true">
        {!iconMissing ? (
          <img
            alt=""
            className="site-link-icon"
            onError={() => setIconMissing(true)}
            src={meta.iconPath}
          />
        ) : null}
        {iconMissing ? (
          <span className={`site-link-fallback ${meta.fallbackClassName ?? ""}`}>
            {meta.shortLabel}
          </span>
        ) : null}
      </span>
      <span>{meta.label}</span><span aria-hidden="true" className="site-link-arrow">↗</span>
    </a>
  );
}

function CopyIcon() {
  return (
    <svg aria-hidden="true" fill="none" height="16" viewBox="0 0 24 24" width="16">
      <path
        d="M9 9.75A2.25 2.25 0 0 1 11.25 7.5h7.5A2.25 2.25 0 0 1 21 9.75v9A2.25 2.25 0 0 1 18.75 21h-7.5A2.25 2.25 0 0 1 9 18.75z"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.6"
      />
      <path
        d="M15 7.5V5.25A2.25 2.25 0 0 0 12.75 3h-7.5A2.25 2.25 0 0 0 3 5.25v9a2.25 2.25 0 0 0 2.25 2.25H9"
        stroke="currentColor"
        strokeLinecap="round"
        strokeLinejoin="round"
        strokeWidth="1.6"
      />
    </svg>
  );
}

export function PlatformPreview({ listing, onBack }: PlatformPreviewProps) {
  const [selectedAdapterIndex, setSelectedAdapterIndex] = useState(0);
  const [copiedFieldKey, setCopiedFieldKey] = useState<string | null>(null);
  const [copyError, setCopyError] = useState("");
  const copyVersion = useRef(0);
  const filteredAdapters = listing
    ? adapters.filter(adapter => adapter.sites.some(site => listing.selectedPlatforms.includes(site)))
    : adapters;
  const clampedAdapterIndex = Math.min(
    selectedAdapterIndex,
    Math.max(filteredAdapters.length - 1, 0),
  );

  useEffect(() => {
    setCopiedFieldKey(null);
    setCopyError("");
    // A copy from the previous listing or tab may resolve out of order.
    copyVersion.current++;
  }, [listing, selectedAdapterIndex]);

  useEffect(() => {
    if (selectedAdapterIndex !== clampedAdapterIndex) {
      setSelectedAdapterIndex(clampedAdapterIndex);
    }
  }, [clampedAdapterIndex, selectedAdapterIndex]);

  if (!listing || filteredAdapters.length === 0) {
    return (
      <section className="panel panel-muted">
        <p className="panel-kicker">Platform Preview</p>
        <h2>{listing ? "No marketplaces selected" : "No listing selected yet"}</h2>
        <p>{listing ? "Edit this listing and select a marketplace to preview it here." : "Create a listing to preview each marketplace."}</p>
      </section>
    );
  }

  // A legacy filename has no bytes. Count and order the same files as the ZIP.
  const activeListing = { ...listing, images: listing.images.filter(image => image.source.kind === "vercel-blob") };
  const adapter = filteredAdapters[clampedAdapterIndex];
  const draft = adapter.createDraft(activeListing);
  const validation = adapter.validate(activeListing);
  const formatted = { ...draft, notes: [...validation.warnings, ...draft.notes] };
  const previewSites = adapter.sites.filter(site => activeListing.selectedPlatforms.includes(site));

  const mainFields = ["title", "price", "description"];
  const fields = [
    ...formatted.fields.filter(field => mainFields.includes(field.key)),
    ...formatted.fields.filter(field => !mainFields.includes(field.key)),
  ];
  const missing = fields.filter(field => !field.value).map(field => field.label);

  async function handleCopy(fieldKey: string, value: string) {
    const version = ++copyVersion.current;
    setCopyError(""); setCopiedFieldKey(null);
    try {
      await navigator.clipboard.writeText(value);
      if (version === copyVersion.current) setCopiedFieldKey(fieldKey);
    } catch {
      if (version === copyVersion.current) setCopyError("Copy was unavailable. Select and copy the preview text manually.");
    }
  }

  function showPreviousPreview() {
    setSelectedAdapterIndex((current) =>
      current === 0 ? filteredAdapters.length - 1 : current - 1,
    );
  }

  function showNextPreview() {
    setSelectedAdapterIndex((current) =>
      current === filteredAdapters.length - 1 ? 0 : current + 1,
    );
  }

  return (
    <section className="panel" id="manual-preview" tabIndex={-1}>
      <div className="panel-header">
        <div>
          <p className="panel-kicker">Manual posting</p>
          <h2 className="preview-title">
            {previewSites.map((site, index) => (
              <span key={site}>
                {index > 0 ? <span className="preview-title-separator"> / </span> : null}
                <SiteLink site={site} />
              </span>
            ))}
            <span className="preview-title-text"> Preview</span>
          </h2>
        </div>
        <div className="preview-header-actions">
          {onBack ? (
            <button className="secondary-button" onClick={onBack} type="button">
              ← Back To General Listing
            </button>
          ) : null}
          <div className="preview-nav">
            {filteredAdapters.length > 1 && <button aria-label="Previous marketplace preview" className="secondary-button" onClick={showPreviousPreview} type="button">
              ←
            </button>}
            <span className="summary-pill" role="status" aria-label="Marketplace preview position">
              {clampedAdapterIndex + 1} / {filteredAdapters.length}
            </span>
            {filteredAdapters.length > 1 && <button aria-label="Next marketplace preview" className="secondary-button" onClick={showNextPreview} type="button">
              →
            </button>}
          </div>
        </div>
      </div>

      {filteredAdapters.length > 1 && <div role="group" aria-label="Choose a preview" className="preview-picker">
        {filteredAdapters.map((choice, index) => (
          <button key={choice.key} className="secondary-button" type="button"
            aria-pressed={index === clampedAdapterIndex} onClick={() => setSelectedAdapterIndex(index)}>
            {choice.sites.filter(site => listing.selectedPlatforms.includes(site)).map(site => platformSiteMeta[site].label).join(" / ")}
          </button>
        ))}
      </div>}
      <p>Local preview only. Saving or copying this text does not create or update a marketplace listing.</p>
      {validation.errors.length > 0 && <div className="notes-box">
        <strong>Check these fields before posting</strong>
        <ul>{validation.errors.map(issue => <li key={issue}>{issue}</li>)}</ul>
      </div>}
      {copiedFieldKey ? <p role="status">Preview text copied.</p> : null}
      {copyError ? <p role="alert">{copyError}</p> : null}

      <div className="preview-fields">
        {fields.filter(field => field.value).map(field => {
          const suggested = /category/i.test(field.key) && field.value.startsWith("Suggested: ");
          const copied = copiedFieldKey === field.key;
          return <div className="preview-group" key={field.key} data-wide={field.multiline}>
            <div className="preview-group-header">
              <span className="preview-label">{field.label}</span>
              {!suggested && <button
                aria-label={"Copy " + field.label}
                className="preview-copy-button"
                onClick={() => handleCopy(field.key, field.value)}
                type="button"
              >
                {copied ? "Copied" : <><CopyIcon /> Copy</>}
              </button>}
            </div>
            <div className="preview-value">
              {field.multiline ? <pre>{field.value}</pre> : <p>{field.value}</p>}
            </div>
          </div>;
        })}
      </div>
      {missing.length > 0 && <p className="preview-missing">Not provided · {missing.join(", ")}</p>}

      {activeListing.images.length !== listing.images.length &&
        <p>Legacy filenames are excluded from photo counts and downloads. Upload the original files to include them.</p>}
      {formatted.photoSets.map((photoSet) => (
        <div className="preview-group" key={photoSet.key}>
          <div className="preview-group-header">
            <span className="preview-label">{photoSet.label} photos</span>
          </div>
          <p>
            {photoSet.imageNames.length} of {photoSet.limit} selected
          </p>
          {photoSet.imageNames.length > 0 ? (
            <div className="image-chip-row">
              {photoSet.imageNames.map((imageName, index) => (
                <span className="image-chip" key={`${photoSet.key}-${imageName}-${index}`}>
                  {index + 1}. {imageName}
                </span>
              ))}
            </div>
          ) : null}
        </div>
      ))}

      {formatted.notes.length > 0 ? (
        <div className="notes-box">
          {formatted.notes.map((note) => (
            <p key={note}>{note}</p>
          ))}
        </div>
      ) : null}
    </section>
  );
}
