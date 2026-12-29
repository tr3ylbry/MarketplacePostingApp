"use client";
import { type CreateListingInput, listingInputIssues } from "../listingFormInput";
import { parseListingAmount } from "../../../domain/money";
import { ListingChanges } from "./ListingChanges";
import { marketplaceTiles } from "./MarketplacePicker";
import { toFormInput, type SimilarItem } from "../listingFormMapping";
import { useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type FormEvent } from "react";
import {
  type Listing,
  type PlatformSiteKey,
} from "../../../domain/listing";

import "./editor.css";
import { useSignOutGuard, useEditorGuard, type EditorDestination } from "../EditorNavigation";

const exitDescriptions = {
  inventory: "returning to saved listings",
  new: "starting a new listing",
  ebay: "opening eBay settings",
  reverb: "opening Reverb settings",
};

interface ListingFormProps {
  template?: SimilarItem;
  initialTitle?: string;
  photoCount?: number;
  children?: ReactNode;
  busy: boolean;
  uncertainCreate: boolean;
  listing: Listing | null;
  latest: Listing | null;
  onReview: (apply: boolean) => void;
  onContinueToPreview: () => void;
  initialSelectedPlatforms: PlatformSiteKey[];
  onSave: (input: CreateListingInput, destination?: EditorDestination) => Promise<Listing | null>;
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
  template?: SimilarItem,
): CreateListingInput {
  if (!listing) {
    return {
      ...emptyState,
      ...template,
      selectedPlatforms: initialSelectedPlatforms,
    };
  }

  return toFormInput(listing);
}

type Field = keyof CreateListingInput;
type TextField = Exclude<Field, "selectedPlatforms" | "imageNames">;
type FieldOptions = { required?: boolean; hint?: string; placeholder?: string };

function focusIssue(field: Field) {
  // A draft can retain invalid fields after a marketplace is deselected.
  // Let the seller reselect it explicitly instead of changing their choices.
  const control = document.getElementById(`listing-${field}`);
  const details = control?.closest("details");
  if (details) details.open = true;
  const toggle = document.querySelector<HTMLButtonElement>(".site-toggle");
  if (!control && toggle?.offsetHeight && toggle.getAttribute("aria-expanded") === "false") {
    toggle.focus();
    return;
  }
  (control ?? document.getElementById("listing-selectedPlatforms"))?.focus();
}

export function ListingForm({
  template, initialTitle, children, photoCount = 0, busy, uncertainCreate, listing, latest, onReview, onContinueToPreview,
  initialSelectedPlatforms, onSave, onDelete, onLeave,
}: ListingFormProps) {
  const [form, setForm] = useState(() => {
    const fields = buildInitialState(listing, initialSelectedPlatforms, template);
    return initialTitle && !listing ? { ...fields, title: initialTitle } : fields;
  });
  const [editingSites, setEditingSites] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [validationAttempt, setValidationAttempt] = useState(0);
  const [destination, setDestination] = useState<EditorDestination | null>(null);
  const [isDirty, setIsDirty] = useState(!!initialTitle);
  const [justSaved, setJustSaved] = useState(false);
  const exitDialog = useRef<HTMLDialogElement>(null);
  const cancelExit = useRef<HTMLButtonElement>(null);
  const errorSummary = useRef<HTMLElement>(null);
  const titleInput = useRef<HTMLInputElement>(null);
  const returningFromReview = useRef(false);

  const preventExit = isDirty || busy || uncertainCreate || !!latest;
  useSignOutGuard(preventExit);
  // Keep the browser warning in sync with the visible save status and navigation guards.
  useLayoutEffect(() => {
    if (!preventExit) return;
    function warn(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
    }
    window.addEventListener("beforeunload", warn);
    return () => window.removeEventListener("beforeunload", warn);
  }, [preventExit]);

  useEditorGuard(target => {
    if (busy) {
      window.alert("Wait for the current save or photo change to finish.");
      return false;
    }
    if (latest) {
      window.alert("Review the newer changes or return to editing before leaving.");
      return false;
    }
    if (!preventExit) return true;
    setDestination(target);
    return false;
  });

  useEffect(() => {
    if (!listing) titleInput.current?.focus();
  }, [listing]);

  useEffect(() => {
    const dialog = exitDialog.current;
    if (destination && dialog && !dialog.open) {
      dialog.showModal();
      cancelExit.current?.focus();
    } else if (!destination && dialog?.open) dialog.close();
  }, [destination]);

  useEffect(() => {
    if (validationAttempt) errorSummary.current?.focus();
  }, [validationAttempt]);

  useEffect(() => {
    if (returningFromReview.current && !latest) {
      returningFromReview.current = false;
      titleInput.current?.focus();
    }
  }, [latest]);

  const saved = useMemo(() => listing ? toFormInput(listing) : undefined, [listing]);
  const issues = useMemo(() => listingInputIssues(form, saved), [form, saved]);
  const activeErrors = validationAttempt ? issues : [];
  const showSites = editingSites || !form.selectedPlatforms.length;
  const usesEbay = form.selectedPlatforms.includes("ebay");
  const usesOfferUp = form.selectedPlatforms.includes("offerup");
  const usesFacebook = form.selectedPlatforms.includes("facebook-marketplace");
  const usesCraigslist = form.selectedPlatforms.includes("craigslist");
  const usesReverb = form.selectedPlatforms.includes("reverb");
  const usesBrand = usesEbay || usesReverb || usesCraigslist || usesOfferUp;
  const usesModel = usesEbay || usesReverb || usesCraigslist;
  const usesType = usesEbay || usesOfferUp;
  const usesCondition = usesEbay || usesOfferUp || usesFacebook || usesCraigslist;

  function hiddenFieldHint(field: Field) {
    if (field.startsWith("craigslist") && !usesCraigslist) return " Select Craigslist to correct it.";
    if (["year", "finish", "manufacturerCountry"].includes(field) && !usesReverb) return " Select Reverb to correct it.";
    if ((field === "brand" && !usesBrand) || (field === "model" && !usesModel) ||
        (field === "type" && !usesType) || (field === "condition" && !usesCondition)) {
      return " Select eBay to correct it.";
    }
    return "";
  }

  function updateField<Key extends Field>(field: Key, value: CreateListingInput[Key]) {
    setReviewed(false);
    setIsDirty(true);
    setJustSaved(false);
    setForm(current => ({ ...current, [field]: value }));
  }

  function formatAmount(field: "price" | "shippingRate" | "purchasePrice") {
    const amount = parseListingAmount(form[field]);
    if (!Number.isFinite(amount)) return;
    const formatted = field === "price" ? amount : amount.toFixed(2);
    if (form[field] !== formatted) setForm(current => ({ ...current, [field]: formatted }));
  }

  const canContinue = !!listing && !isDirty;
  const saveDisabled = uncertainCreate || canContinue || busy;
  async function save(exit?: EditorDestination) {
    if (saveDisabled || latest) return;
    // Close the dialog before directing focus to errors or conflict review.
    setDestination(null);
    if (issues.length) {
      setValidationAttempt(value => value + 1);
      return;
    }
    const persisted = await onSave(form, exit);
    if (persisted) {
      // Render the actual normalized values that now back this version.
      setForm(toFormInput(persisted));
      setIsDirty(false);
      setReviewed(false);
      setJustSaved(true);
      setValidationAttempt(0);
    }
  }
  function handleSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    void save();
  }

  function field(name: TextField, label: string, options: FieldOptions = {}) {
    const error = activeErrors.find(issue => issue.field === name);
    const id = `listing-${name}`;
    const amount = name === "price" || name === "shippingRate" || name === "purchasePrice";
    const props = {
      id, value: form[name], placeholder: options.placeholder,
      "aria-required": options.required,
      "aria-invalid": !!error,
      "aria-describedby": error ? `${id}-error` : options.hint ? `${id}-hint` : undefined,
    };
    return <div className="editor-field">
      <label htmlFor={id}>
        {label}{options.required && <span className="required-indicator" aria-hidden="true">*</span>}
      </label>
      {name === "description" ? (
        <textarea {...props} rows={4} onChange={event => updateField(name, event.target.value)} />
      ) : (
        <input {...props} ref={name === "title" ? titleInput : undefined}
          inputMode={amount ? "decimal" : name === "craigslistPhoneNumber" ? "tel" : name === "youtubeLink" ? "url" : undefined}
          onChange={event => updateField(name, event.target.value)}
          onBlur={amount ? () => formatAmount(name) : undefined} />
      )}
      {error ? <span id={`${id}-error`} className="editor-error">{error.message}</span>
        : options.hint && <span id={`${id}-hint`}>{options.hint}</span>}
    </div>;
  }

  return (
    <>
      {listing && latest && <ListingChanges base={listing} latest={latest} draft={form}
        cancel={() => {
          returningFromReview.current = true;
          setIsDirty(true);
          setJustSaved(false);
          onReview(false);
        }}
        apply={merged => {
          returningFromReview.current = true;
          setForm(merged);
          setIsDirty(true);
          setReviewed(true);
          setJustSaved(false);
          onReview(true);
        }} />}

      <section className="panel listing-editor" id="listing-editor" hidden={!!latest}>
        <header className="editor-header">
          <div>
            <h2>{listing ? "Edit listing" : "Create listing"}</h2>
            {template && !listing
              ? <p>New unsaved draft. Check the copied text for old prices and contact details. Review your destinations and enter a new price. Photos, contact fields, costs and posting history stay with the original.</p>
              : <p>Save privately. You decide where and when to post.</p>}
          </div>
          <button className="secondary-button" type="button"
            onClick={() => isDirty ? setDestination("inventory") : onLeave("inventory")}>
            Close editor
          </button>
        </header>
        {reviewed && isDirty && <p role="status">Changes combined. Review and save this version.</p>}

        {activeErrors.length > 0 && <aside ref={errorSummary} tabIndex={-1} role="alert"
          aria-labelledby="listing-errors-title" className="editor-failure">
          <h3 id="listing-errors-title">Complete These Fields</h3>
          <ul>
            {activeErrors.map(({ field, message }) => <li key={field}>
              <button type="button" onClick={() => focusIssue(field)}>{message}{hiddenFieldHint(field)}</button>
            </li>)}
          </ul>
        </aside>}

        <button type="button" className="site-toggle secondary-button"
          aria-expanded={showSites} aria-controls="listing-selectedPlatforms"
          disabled={!form.selectedPlatforms.length} onClick={() => setEditingSites(!editingSites)}>
          {form.selectedPlatforms.length === 1
            ? marketplaceTiles.find(tile => tile.key === form.selectedPlatforms[0])?.label
            : `${form.selectedPlatforms.length} marketplaces`}
          <span>{!form.selectedPlatforms.length ? "Choose at least one" : showSites ? "Done" : "Change"}</span>
        </button>
        <fieldset className="marketplace-preferences" id="listing-selectedPlatforms"
          tabIndex={-1} aria-describedby="marketplace-help"
          aria-invalid={!!validationAttempt && !form.selectedPlatforms.length}>
          <legend>Marketplaces</legend>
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
          <p id="marketplace-help">Pick at least one for previews and photo folders. Deselecting keeps your saved details.</p>
        </fieldset>

        {children}
        <form className="listing-form" onSubmit={handleSubmit}>
          <section className="editor-section">
            <div className="editor-heading">
              <h3>Item details</h3>
              <span>* Required to save</span>
            </div>
            {field("title", "Title", {
              required: true, hint: "At least 4 characters", placeholder: "Fender Player Stratocaster with case",
            })}
            <div className="editor-row">
              {field("price", "Price (USD)", { required: true, placeholder: "250.00" })}
              {usesCondition && field("condition", "Condition", {
                placeholder: "Used, excellent",
                hint: usesOfferUp || usesFacebook || usesCraigslist ? "Needed for your marketplace preview" : undefined,
              })}
            </div>
            {field("description", "Description", {
              required: true, hint: "At least 20 characters",
              placeholder: "Describe the condition, any flaws, what’s included and how buyers can get it.",
            })}
            {usesBrand && <div className="editor-row">
              {field("brand", "Brand / Make", { required: usesReverb, placeholder: "Fender" })}
              {usesModel && field("model", "Model", { required: usesReverb, placeholder: "Player Stratocaster" })}
              {usesType && field("type", "Type", { placeholder: "Electric guitar" })}
            </div>}
          </section>

          {usesCraigslist && <section className="editor-section">
            <h3>Craigslist contact</h3>
            {(!form.brand.trim() || !form.model.trim()) && <span className="editor-guide">Add the make and model to complete the Craigslist preview.</span>}
            <div className="editor-row">
              {field("craigslistCity", "City", { required: true })}
              {field("craigslistZipCode", "Zip Code", { required: true })}
            </div>
            <div className="editor-row">
              {field("craigslistContactName", "Contact Name", { required: true })}
              {field("craigslistPhoneNumber", "Phone Number", { required: true })}
            </div>
            <details>
              <summary>Address and dimensions (optional)</summary>
              <div className="editor-row">
                {field("craigslistStreet", "Street")}
                {field("craigslistCrossStreet", "Cross Street")}
                {field("craigslistSizeDimensions", "Size / Dimensions")}
              </div>
            </details>
          </section>}

          {usesReverb && <section className="editor-section">
            <h3>Reverb</h3>
            {field("reverbCategory", "Reverb category", { hint: "For your preview. Confirm the category on Reverb." })}
            <div className="editor-row">
              {field("shippingRate", "Shipping Rate (USD)", {
                required: true, hint: "Enter 0 for free shipping", placeholder: "0.00",
              })}
              {field("purchasePrice", "What You Paid (USD)", { placeholder: "Optional" })}
            </div>
            <details>
              <summary>Year, finish, origin and video (optional)</summary>
              <div className="editor-row">
                {field("year", "Year")}
                {field("finish", "Finish")}
                {field("manufacturerCountry", "Manufacturer’s Country")}
              </div>
              {field("youtubeLink", "YouTube Link")}
            </details>
          </section>}

          <div className="editor-save">
            <div role={justSaved ? "status" : undefined}>
              {uncertainCreate ? "Check inventory before saving again."
                : isDirty ? "Unsaved changes"
                : justSaved ? <strong>Saved!</strong>
                : listing ? "Saved in inventory" : "Save to add photos"}
              {canContinue && <span>Continue to marketplace previews or add photos below.</span>}
            </div>
            <button className={canContinue ? "secondary-button" : "primary-button"} disabled={saveDisabled} type="submit">
              {listing ? "Save Changes" : photoCount ? `Save listing & upload ${photoCount}` : "Save Listing"}
            </button>
            {canContinue && <button className="primary-button" onClick={onContinueToPreview} type="button">
              Continue
            </button>}
          </div>
        </form>
        <div className="editor-other">
          {listing ? <>
            <button className="secondary-button" type="button"
              onClick={() => isDirty ? setDestination("new") : onLeave("new")}>Start another listing</button>
            <button className="danger-button" type="button" onClick={() => onDelete(listing.id)}>Delete</button>
          </> : <button className="secondary-button" type="button"
            onClick={() => isDirty ? setDestination("inventory") : onLeave("inventory")}>Back to inventory</button>}
        </div>
      </section>

      <dialog ref={exitDialog} onCancel={() => setDestination(null)}
        aria-labelledby="exit-create-title" className="modal-card">
        <p className="panel-kicker">Exit Listing</p>
        <h2 id="exit-create-title">Save Before Leaving?</h2>
        <p className="modal-copy">{uncertainCreate
          ? "Check inventory before saving again. Leaving will discard your unsaved edits."
          : `Save your changes before ${destination && exitDescriptions[destination]}, or leave without saving.`}
        </p>
        <div className="modal-actions">
          <button className="primary-button" onClick={() => destination && save(destination)} disabled={saveDisabled} type="button">
            {photoCount ? `Save, upload ${photoCount} & exit` : "Save And Exit"}
          </button>
          <button className="secondary-button" onClick={() => {
            if (!destination) return;
            setDestination(null);
            onLeave(destination);
          }} type="button">Exit Without Saving</button>
          <button ref={cancelExit} className="secondary-button" onClick={() => setDestination(null)} type="button">
            Cancel
          </button>
        </div>
      </dialog>
    </>
  );
}
