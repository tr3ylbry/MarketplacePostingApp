"use client";
import { type CreateListingInput, invalidOptionalAmount, validateListingInput } from "../listingFormInput";
import { parseListingAmount } from "../../../domain/money";
import { ListingChanges } from "./ListingChanges";
import { marketplaceTiles } from "./MarketplacePicker";
import { toFormInput } from "../listingFormMapping";
import { useEffect, useMemo, useRef, useState, type FormEvent } from "react";
import {
  type Listing,
  type PlatformSiteKey,
} from "../../../domain/listing";

import { useEditorGuard, type EditorDestination } from "../EditorNavigation";

const exitDescriptions = {
  inventory: "returning to saved listings",
  new: "starting a new listing",
  ebay: "opening eBay settings",
  reverb: "opening Reverb settings",
};

interface ListingFormProps {
  busy: boolean;
  hasSavedListings: boolean;
  mode: "create" | "edit";
  listing: Listing | null;
  latest: Listing | null;
  onReview: (apply: boolean) => void;
  onContinueToPreview: () => void;
  initialSelectedPlatforms: PlatformSiteKey[];
  onCreate: (input: CreateListingInput) => Promise<boolean>;
  onSaveAndExit: (input: CreateListingInput, destination: EditorDestination) => Promise<boolean>;
  onUpdate: (listingId: string, input: CreateListingInput) => Promise<boolean>;
  onDelete: (listingId: string) => void;
  onLeave: (destination: EditorDestination) => void;
}

const emptyState: CreateListingInput = {
  selectedPlatforms: [],
  brand: "",
  model: "",
  type: "",
  year: "",
  finish: "",
  manufacturerCountry: "",
  ebayCategory: "",
  offerupCategory: "",
  offerupSubcategory: "",
  facebookCategory: "",
  craigslistCategory: "",
  reverbCategory: "",
  reverbSubcategory: "",
  reverbAdditionalSubcategory: "",
  title: "",
  description: "",
  price: "",
  condition: "",
  youtubeLink: "",
  purchasePrice: "",
  shippingRate: "",
  craigslistCity: "",
  craigslistZipCode: "",
  craigslistSizeDimensions: "",
  craigslistPhoneNumber: "",
  craigslistContactName: "",
  craigslistStreet: "",
  craigslistCrossStreet: "",
  imageNames: [],
};

function buildInitialState(
  listing: Listing | null,
  initialSelectedPlatforms: PlatformSiteKey[],
): CreateListingInput {
  if (!listing) {
    return {
      ...emptyState,
      selectedPlatforms: initialSelectedPlatforms,
    };
  }

  return toFormInput(listing);
}

const lowercaseWords = new Set([
  "a",
  "an",
  "and",
  "as",
  "at",
  "for",
  "in",
  "of",
  "on",
  "or",
  "the",
  "to",
]);

const wordOverrides: Record<string, string> = {
  ebay: "eBay",
  facebook: "Facebook",
  youtube: "YouTube",
};

function formatLabelText(label: string) {
  return label
    .split(" ")
    .map((word, wordIndex) =>
      word
        .split("-")
        .map((segment, segmentIndex) => {
          const normalized = segment.toLowerCase();

          if (wordOverrides[normalized]) {
            return wordOverrides[normalized];
          }

          if (!normalized) {
            return segment;
          }

          if (wordIndex > 0 && segmentIndex === 0 && lowercaseWords.has(normalized)) {
            return normalized;
          }

          return normalized.charAt(0).toUpperCase() + normalized.slice(1);
        })
        .join("-"),
    )
    .join(" ");
}

function RequiredLabel({
  label,
  required,
}: {
  label: string;
  required?: boolean;
}) {
  return (
    <span className="field-label">
      {formatLabelText(label)}
      {required ? <span className="required-indicator">*</span> : null}
    </span>
  );
}

export function ListingForm({
  busy,
  hasSavedListings,
  mode,
  listing,
  latest,
  onReview,
  onContinueToPreview,
  initialSelectedPlatforms,
  onCreate,
  onSaveAndExit,
  onUpdate,
  onDelete,
  onLeave,
}: ListingFormProps) {
  const [form, setForm] = useState<CreateListingInput>(
    buildInitialState(listing, initialSelectedPlatforms),
  );
  const [reviewed, setReviewed] = useState(false);
  const [submitAttempted, setSubmitAttempted] = useState(false);
  const [destination, setDestination] = useState<EditorDestination | null>(null);
  const showExitModal = destination !== null;
  const [hasSavedDraft, setHasSavedDraft] = useState(mode === "edit" && Boolean(listing));
  const [isDirty, setIsDirty] = useState(false);
  useEditorGuard(target => {
    if (busy) {
      window.alert("Wait for the current save or photo change to finish.");
      return false;
    }
    if (latest) {
      window.alert("Review the newer changes or return to editing before leaving.");
      return false;
    }
    if (!isDirty) return true;
    setDestination(target);
    return false;
  });
  const [showSavedToast, setShowSavedToast] = useState(false);
  const exitDialog = useRef<HTMLDialogElement>(null);
  const cancelExit = useRef<HTMLButtonElement>(null);
  const errorSummary = useRef<HTMLElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const [validationAttempt, setValidationAttempt] = useState(0);
  useEffect(() => { if (mode === "create") titleInput.current?.focus(); }, [mode]);

  useEffect(() => {
    const dialog = exitDialog.current;
    if (showExitModal && dialog && !dialog.open) { dialog.showModal(); cancelExit.current?.focus(); }
    else if (!showExitModal && dialog?.open) dialog.close();
  }, [showExitModal]);

  useEffect(() => {
    if (validationAttempt) errorSummary.current?.focus();
  }, [validationAttempt]);


  useEffect(() => {
    if (!showSavedToast) {
      return;
    }

    const timeoutId = window.setTimeout(() => {
      setShowSavedToast(false);
    }, 3000);

    return () => {
      window.clearTimeout(timeoutId);
    };
  }, [showSavedToast]);

  const returningFromReview = useRef(false);
  useEffect(() => {
    if (returningFromReview.current && !latest) {
      returningFromReview.current = false;
      titleInput.current?.focus();
    }
  }, [latest]);

  const nextInput = form;

  const validationErrors = useMemo(() => validateListingInput(nextInput), [nextInput]);
  const activeErrors = submitAttempted ? validationErrors : [];

  const usesEbay = form.selectedPlatforms.includes("ebay");
  const usesOfferUp = form.selectedPlatforms.includes("offerup");
  const usesFacebook = form.selectedPlatforms.includes("facebook-marketplace");
  const usesCraigslist = form.selectedPlatforms.includes("craigslist");
  const usesReverb = form.selectedPlatforms.includes("reverb");

  function updateField<Key extends keyof CreateListingInput>(
    field: Key,
    value: CreateListingInput[Key],
  ) {
    setReviewed(false);
    setIsDirty(true);
    setShowSavedToast(false);
    setForm((current) => ({ ...current, [field]: value }));
  }

  function formatAmount(field: "price" | "shippingRate" | "purchasePrice") {
    const amount = parseListingAmount(form[field]);
    if (!Number.isFinite(amount)) return;
    const formatted = field === "price" ? amount : amount.toFixed(2);
    if (form[field] !== formatted) setForm(current => ({ ...current, [field]: formatted }));
  }

  function handleDelete() {
    if (!listing) {
      return;
    }

    onDelete(listing.id);
  }

  async function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    setSubmitAttempted(true);

    if (validationErrors.length > 0) {
      setValidationAttempt(value => value + 1);
      return;
    }

    if (mode === "edit" && listing) {
      const saved = await onUpdate(
        listing.id,
        nextInput,
      );
      if (!saved) return;
      setHasSavedDraft(true);
      setIsDirty(false);
      setShowSavedToast(true);
      return;
    }

    if (!await onCreate(nextInput)) return;
    setHasSavedDraft(true);
    setIsDirty(false);
    setShowSavedToast(true);
  }

  function handleExitClick() {
    setDestination("inventory");
  }

  function handleExitWithoutSaving() {
    if (!destination) return;
    setDestination(null);
    onLeave(destination);
  }

  async function handleSaveAndExit() {
    setSubmitAttempted(true);

    if (validationErrors.length > 0) {
      setDestination(null);
      setValidationAttempt(value => value + 1);
      return;
    }

    if (destination) await onSaveAndExit(nextInput, destination);
    setDestination(null);
  }

  const canContinue = hasSavedDraft && !isDirty;
  const isSaveDisabled = mode === "edit" && !isDirty;

  return (
    <>
      {listing && latest && <ListingChanges base={listing} latest={latest} draft={form}
        cancel={() => {
          returningFromReview.current = true;
          setIsDirty(true);
          setShowSavedToast(false);
          onReview(false);
        }}
        apply={merged => {
          returningFromReview.current = true;
          setForm(merged);
          setIsDirty(true);
          setReviewed(true);
          setShowSavedToast(false);
          onReview(true);
        }} />}
      <section className="panel" hidden={!!latest}>
        {reviewed && isDirty && <p role="status">Changes combined. Review and save this version.</p>}
        <div className="panel-header">
          <div>
            <p className="panel-kicker">{mode === "edit" ? "Edit Listing" : "Create Listing"}</p>
            <h2>{mode === "edit" ? "Update Listing" : "Create Listing"}</h2>
          </div>
          <div className="preview-actions">
            {mode === "create" ? (
              <>
                {hasSavedListings ? (
                  <button className="secondary-button" onClick={() => isDirty ? handleExitClick() : onLeave("inventory")} type="button">
                    Edit & Delete
                  </button>
                ) : null}
                <button className="secondary-button" onClick={handleExitClick} type="button">
                  Exit To Home
                </button>
              </>
            ) : null}
            {mode === "edit" ? (
              <button className="secondary-button" onClick={handleExitClick} type="button">
                Exit To Home
              </button>
            ) : null}
            {mode === "edit" ? (
              <button className="secondary-button" onClick={() => isDirty ? setDestination("new") : onLeave("new")} type="button">
                Create A Listing
              </button>
            ) : null}
            {mode === "edit" && listing ? (
              <button className="danger-button" onClick={handleDelete} type="button">
                Delete
              </button>
            ) : null}
          </div>
        </div>

        <fieldset className="marketplace-preferences" aria-describedby="marketplace-help">
          <legend>Marketplaces for previews and photo downloads</legend>
          <div className="image-chip-row">
            {marketplaceTiles.map(({ key, label }) => (
              <label className="checkbox-row" key={key}>
                <input type="checkbox" checked={form.selectedPlatforms.includes(key)}
                  onChange={event => updateField("selectedPlatforms", event.target.checked
                    ? [...form.selectedPlatforms, key] : form.selectedPlatforms.filter(site => site !== key))} />
                {label}
              </label>
            ))}
          </div>
          <p id="marketplace-help">Choose at least one. Save to update previews and photo folders.
            Removing a selection keeps its fields and any marketplace drafts.</p>
        </fieldset>

        <form className="listing-form" onSubmit={handleSubmit}>
          <p>Save keeps this listing in your private inventory. Required fields are marked *. Marketplace preparation is a separate action.</p>
          <section className="form-section">
            <div className="form-section-header">
              <h3>Shared Fields</h3>
            </div>

            <div className="field-row single">
              <label>
                <RequiredLabel label="Title" required />
                <input
                  ref={titleInput}
                  aria-required="true"
                  maxLength={35}
                  onChange={(event) => updateField("title", event.target.value)}
                  placeholder="Fender Player Stratocaster"
                  value={form.title}
                />
              </label>
            </div>

            <div className="field-row single">
              <label>
                <RequiredLabel label="Description" required />
                <textarea
                  aria-required="true"
                  onChange={(event) => updateField("description", event.target.value)}
                  placeholder="Include condition details, included accessories, pickup or shipping notes, and anything a buyer should know."
                  rows={7}
                  value={form.description}
                />
              </label>
            </div>

            <div className="field-row">
              <label>
                <RequiredLabel label="Price" required />
                <input
                  aria-required="true"
                  inputMode="decimal"
                  aria-invalid={submitAttempted && !(parseListingAmount(form.price) > 0)}
                  onChange={event => updateField("price", event.target.value)}
                  onBlur={() => formatAmount("price")}
                  placeholder="39.00"
                  type="text"
                  value={form.price}
                />
              </label>

              {(usesEbay || usesOfferUp || usesFacebook || usesCraigslist) ? (
                <label>
                  <RequiredLabel label="Condition" required={usesOfferUp || usesFacebook || usesCraigslist} />
                  <input
                    maxLength={35}
                    onChange={(event) => updateField("condition", event.target.value)}
                    placeholder="Like New"
                    value={form.condition}
                  />
                </label>
              ) : null}
            </div>
          </section>

          {usesEbay ? (
            <section className="form-section">
              <div className="form-section-header">
                <h3>{usesReverb ? "eBay and Reverb Fields" : "eBay Fields"}</h3>
              </div>
              <p className="section-helper">
                The preview uses your saved title and condition and suggests a category.
              </p>

              <div className="field-row">
                <label>
                  <RequiredLabel label="Brand" required={usesReverb} />
                  <input
                    maxLength={35}
                    onChange={(event) => updateField("brand", event.target.value)}
                    placeholder="Tiptop Audio"
                    value={form.brand}
                  />
                </label>

                <label>
                  <RequiredLabel label="Type" />
                  <input
                    maxLength={35}
                    onChange={(event) => updateField("type", event.target.value)}
                    placeholder="Power Cable"
                    value={form.type}
                  />
                </label>

                <label>
                  <RequiredLabel label="Model" required={usesReverb} />
                  <input
                    maxLength={35}
                    onChange={(event) => updateField("model", event.target.value)}
                    placeholder="10 To 16 Pin Eurorack Cable"
                    value={form.model}
                  />
                </label>
              </div>
            </section>
          ) : null}

          {(usesOfferUp || usesFacebook) ? (
            <section className="form-section">
              <div className="form-section-header">
                <h3>
                  {usesOfferUp && usesFacebook
                    ? "OfferUp / Facebook Marketplace Fields"
                    : usesOfferUp
                      ? "OfferUp Fields"
                      : "Facebook Marketplace Fields"}
                </h3>
              </div>

              <p className="section-helper">
                Category suggestions for these previews will be generated from the
                listing title and description.
              </p>

              {usesOfferUp ? (
                <div className="field-row">
                  <label>
                    <RequiredLabel label="Brand" required={usesReverb} />
                    <input
                      maxLength={35}
                      onChange={(event) => updateField("brand", event.target.value)}
                      placeholder="Boss"
                      value={form.brand}
                    />
                  </label>

                  <label>
                    <RequiredLabel label="Type" />
                    <input
                      maxLength={35}
                      onChange={(event) => updateField("type", event.target.value)}
                      placeholder="Looper"
                      value={form.type}
                    />
                  </label>
                </div>
              ) : null}
            </section>
          ) : null}

          {usesCraigslist ? (
            <section className="form-section">
              <div className="form-section-header">
                <h3>Craigslist Fields</h3>
              </div>

              <p className="section-helper">
                Craigslist category will be suggested automatically in the preview.
              </p>

              <div className="field-row">
                <label>
                  <RequiredLabel label="Make / Manufacturer" required />
                  <input
                    maxLength={35}
                    onChange={(event) => updateField("brand", event.target.value)}
                    placeholder="Yamaha"
                    value={form.brand}
                  />
                </label>

                <label>
                  <RequiredLabel label="Model Name / Number" required />
                  <input
                    maxLength={35}
                    onChange={(event) => updateField("model", event.target.value)}
                    placeholder="P-125"
                    value={form.model}
                  />
                </label>
              </div>

              <div className="field-row">
                <label>
                  <RequiredLabel label="City" required />
                  <input
                    maxLength={35}
                    onChange={(event) => updateField("craigslistCity", event.target.value)}
                    placeholder="North Phoenix"
                    value={form.craigslistCity}
                  />
                </label>

                <label>
                  <RequiredLabel label="Zip Code" required />
                  <input
                    maxLength={35}
                    onChange={(event) => updateField("craigslistZipCode", event.target.value)}
                    placeholder="85032"
                    value={form.craigslistZipCode}
                  />
                </label>

                <label>
                  <RequiredLabel label="Contact Name" required />
                  <input
                    maxLength={35}
                    onChange={(event) => updateField("craigslistContactName", event.target.value)}
                    placeholder="Trey"
                    value={form.craigslistContactName}
                  />
                </label>
              </div>

              <div className="field-row">
                <label>
                  <RequiredLabel label="Phone Number" required />
                  <input
                    maxLength={35}
                    onChange={(event) => updateField("craigslistPhoneNumber", event.target.value)}
                    placeholder="602-555-0199"
                    value={form.craigslistPhoneNumber}
                  />
                </label>

                <label>
                  <RequiredLabel label="Size / Dimensions" />
                  <input
                    maxLength={35}
                    onChange={(event) =>
                      updateField("craigslistSizeDimensions", event.target.value)
                    }
                    placeholder="24 x 16 x 6"
                    value={form.craigslistSizeDimensions}
                  />
                </label>

                <label>
                  <RequiredLabel label="Street" />
                  <input
                    maxLength={35}
                    onChange={(event) => updateField("craigslistStreet", event.target.value)}
                    placeholder="Greenway Rd"
                    value={form.craigslistStreet}
                  />
                </label>
              </div>

              <div className="field-row single">
                <label>
                  <RequiredLabel label="Cross Street" />
                  <input
                    maxLength={35}
                    onChange={(event) => updateField("craigslistCrossStreet", event.target.value)}
                    placeholder="32nd St"
                    value={form.craigslistCrossStreet}
                  />
                </label>
              </div>
            </section>
          ) : null}

          {usesReverb ? (
            <section className="form-section">
              <div className="form-section-header">
                <h3>Reverb Fields</h3>
              </div>

              <p className="section-helper">
                Reverb categories will be suggested automatically in the preview.
              </p>

              {!usesEbay && (
                <div className="field-row">
                  <label>
                    <RequiredLabel label="Brand" required />
                    <input
                      maxLength={35}
                      onChange={(event) => updateField("brand", event.target.value)}
                      placeholder="Gibson"
                      value={form.brand}
                    />
                  </label>

                  <label>
                    <RequiredLabel label="Model" required />
                    <input
                      maxLength={35}
                      onChange={(event) => updateField("model", event.target.value)}
                      placeholder="Les Paul Studio"
                      value={form.model}
                    />
                  </label>
                </div>
              )}

              <div className="field-row single">
                <label>
                  <RequiredLabel label="Shipping Rate" required />
                  <input
                    inputMode="decimal"
                    aria-required="true"
                    aria-invalid={submitAttempted && !Number.isFinite(parseListingAmount(form.shippingRate))}
                    onChange={event => updateField("shippingRate", event.target.value)}
                    onBlur={() => formatAmount("shippingRate")}
                    placeholder="49.99"
                    type="text"
                    value={form.shippingRate}
                  />
                </label>
              </div>

              <div className="field-row">
                <label>
                  <RequiredLabel label="Year" />
                  <input
                    maxLength={35}
                    onChange={(event) => updateField("year", event.target.value)}
                    placeholder="2018"
                    value={form.year}
                  />
                </label>

                <label>
                  <RequiredLabel label="Finish" />
                  <input
                    maxLength={35}
                    onChange={(event) => updateField("finish", event.target.value)}
                    placeholder="Smokehouse Burst"
                    value={form.finish}
                  />
                </label>

                <label>
                  <RequiredLabel label="Manufacturer's Country" />
                  <input
                    maxLength={35}
                    onChange={(event) => updateField("manufacturerCountry", event.target.value)}
                    placeholder="USA"
                    value={form.manufacturerCountry}
                  />
                </label>
              </div>

              <div className="field-row">
                <label>
                  <RequiredLabel label="What You Paid" />
                  <input
                    inputMode="decimal"
                    aria-invalid={submitAttempted && invalidOptionalAmount(form.purchasePrice)}
                    onChange={event => updateField("purchasePrice", event.target.value)}
                    onBlur={() => formatAmount("purchasePrice")}
                    placeholder="850.00"
                    type="text"
                    value={form.purchasePrice}
                  />
                </label>

                <label>
                  <RequiredLabel label="YouTube Link" />
                  <input
                    maxLength={35}
                    onChange={(event) => updateField("youtubeLink", event.target.value)}
                    placeholder="youtu.be/demo"
                    value={form.youtubeLink}
                  />
                </label>
              </div>
            </section>
          ) : null}

          {!listing ? <p>Save this listing to upload persistent photos.</p> : null}

          <div className="form-footer-actions">
            <button className="primary-button" disabled={isSaveDisabled} type="submit">
              {mode === "edit" ? "Save Changes" : "Save Listing"}
            </button>
            {canContinue ? (
              <button
                className="secondary-button continue-button"
                onClick={onContinueToPreview}
                type="button"
              >
                Continue
              </button>
            ) : null}
          </div>
        </form>
      </section>

      {!latest && activeErrors.length > 0 ? (
        <aside ref={errorSummary} tabIndex={-1} role="alert" aria-labelledby="listing-errors-title" className="validation-dock">
          <div className="validation-card">
            <p className="panel-kicker">Missing Fields</p>
            <h2 id="listing-errors-title">Complete These Fields</h2>
            <ul className="validation-list">
              {activeErrors.map((error) => (
                <li key={error}>{error}</li>
              ))}
            </ul>
          </div>
        </aside>
      ) : null}

      {!latest && showSavedToast ? (
        <div aria-live="polite" className="save-toast" role="status">
          <strong>Saved!</strong>
          <span>Your listing changes are ready.</span>
        </div>
      ) : null}

      <dialog ref={exitDialog} onCancel={() => setDestination(null)}
        aria-labelledby="exit-create-title"
        className="modal-card"
      >
        <p className="panel-kicker">Exit Listing</p>
        <h2 id="exit-create-title">Save Before Leaving?</h2>
        <p className="modal-copy">
          Save your changes before {destination && exitDescriptions[destination]}, or leave without saving.
        </p>
        <div className="modal-actions">
          <button className="primary-button" onClick={handleSaveAndExit} type="button">
            Save And Exit
          </button>
          <button
            className="secondary-button"
            onClick={handleExitWithoutSaving}
            type="button"
          >
            Exit Without Saving
          </button>
          <button
            ref={cancelExit}
            className="secondary-button"
            onClick={() => setDestination(null)}
            type="button"
          >
            Cancel
          </button>
        </div>
      </dialog>
    </>
  );
}
