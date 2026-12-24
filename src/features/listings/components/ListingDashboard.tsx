import { photoTargets } from "../../../platforms/photoTargets";
import { getListingAgeLabel, listingStatusSchema, type ListingStatus } from "../../../domain/listing";
import { MAX_INVENTORY_QUERY_LENGTH, type DestinationFilter, type InventoryPage } from "../../../application/inventory";
import { InventoryFilters } from "./InventoryFilters";
import { Cover, InventoryPhotos } from "./InventoryPhotos";
import Link from "next/link";
import Form from "next/form";
import { DeleteListingButton } from "./DeleteListingButton";
import { inventoryHref } from "../inventoryNavigation";

interface ListingDashboardProps {
  inventory?: InventoryPage;
  query: string;
  status?: ListingStatus;
  destination?: DestinationFilter;
  error?: string;
  invalidSearch?: boolean;
  retryHref?: string;
}

export function ListingDashboard({ inventory, query, status, destination, error, invalidSearch = false, retryHref }: ListingDashboardProps) {
  const first = inventory?.items.length ? (inventory.page - 1) * inventory.pageSize + 1 : 0;
  const last = first && inventory ? first + inventory.items.length - 1 : 0;
  const totals = inventory?.overview;
  return (
    <section className="inventory-panel" aria-labelledby="inventory-heading">
      <div className="panel-header">
        <div>
          <p className="panel-kicker">Inventory</p>
          <h2 id="inventory-heading">Saved listings</h2>
        </div>
        <Link className="primary-button" href="/listings/new"><span aria-hidden="true">＋ </span>Create New Listing</Link>
      </div>
      {totals && <dl className="totals" aria-label="Local totals for matching listings">
        <div><dt>Active</dt><dd>{totals.active}</dd></div>
        <div><dt>Drafts</dt><dd>{totals.draft}</dd></div>
        <div><dt>Sold</dt><dd>{totals.sold}</dd></div>
        <div><dt>Active + draft value</dt><dd>{new Intl.NumberFormat("en-US", { style: "currency", currency: "USD" }).format(Number(totals.openValue))}</dd></div>
      </dl>}
      <div className="search-summary">
        <strong>Local inventory</strong>
        {inventory ? <span className="summary-pill">{inventory.matchingCount} {query || status || destination ? "matching" : "total"}</span> : null}
      </div>

      <InventoryFilters key={JSON.stringify([query, status, destination, error])} filtered={!!(query || status || destination || error)}>
        <Form action="/listings" prefetch={false} className="inventory-search" aria-label="Search saved inventory">
          <label htmlFor="inventory-query">Search inventory titles
            <input key={query} id="inventory-query" name="q" type="search" placeholder="Search by title…" defaultValue={query}
              maxLength={MAX_INVENTORY_QUERY_LENGTH} aria-invalid={invalidSearch || undefined}
              aria-describedby={invalidSearch ? "inventory-search-help inventory-search-error" : "inventory-search-help"} />
          </label>
          <label>Local status
            <select key={status ?? "all"} name="status" defaultValue={status ?? ""}>
              <option value="">All statuses</option>
              {listingStatusSchema.options.map(value => <option key={value} value={value}>{value}</option>)}
            </select>
          </label>
          <label>Marketplace filter
            <select key={destination ?? "all"} name="destination" defaultValue={destination ?? ""}>
              <option value="">All destinations</option>
              <option value="manual-notes">Has manual posting notes</option>
              <optgroup label="Selected destination">
                {photoTargets.map(({ key, label }) => <option key={key} value={key}>{label}</option>)}
              </optgroup>
            </select>
          </label>
          <button type="submit" className="primary-button">Apply filters</button>
          {query || status || destination || error ? <Link className="secondary-button" href="/listings" prefetch={false}>Clear filters</Link> : null}
        </Form>
        <p id="inventory-search-help">Filter by planned destination or find manual posting notes, even after deselection.</p>
      </InventoryFilters>
      {error ? <p role="alert" id="inventory-search-error">{error} {retryHref ? <a href={retryHref}>Try again</a> : null}</p> : null}

      {inventory ? <>
        {inventory.matchingCount === 0 ? (
          <p className="empty-state">{destination ? "No listings match these filters. Try another destination or clear the search." : status ? <>No {status} listings match these filters. Clear the search or choose another status.</> : query ? <>No saved listings match “{query}”. Clear the search or try another title.</>
            : "Your saved listings will appear here with status and age."}</p>
        ) : <>
          <InventoryPhotos key={JSON.stringify([inventory.page, query, status, destination])}>
            <p role="status">Showing {first}–{last} of {inventory.matchingCount} {query || status || destination ? "matching listings" : "saved listings"}.</p>
            <div className="dashboard-list">
              {inventory.items.map(listing => <article className="listing-card" key={listing.id}>
                <Cover key={listing.coverId} imageId={listing.coverId} listingId={listing.id} />
                <div className="listing-card-header">
                  <h3><Link prefetch={false} href={`/listings/${encodeURIComponent(listing.id)}`}>{listing.title}</Link></h3>
                  <span className={`status-pill status-${listing.status}`}>{listing.status}</span>
                </div>
                <p className="listing-price">${listing.askingPrice.amount.toFixed(2)}</p>
                <p>{listing.categoryLabel} · {listing.condition || "No Condition"}</p>
                <div className="destinations">
                  <span className="sr-only">Selected destinations</span>
                  {photoTargets.filter(target => listing.selectedPlatforms.some(site => site === target.key))
                    .map(target => <span key={target.key}><img src={`/marketplace-icons/${target.key}-tile.png`} width="18" height="18" alt="" />{target.label}</span>)}
                  {!listing.selectedPlatforms.length && "No destinations"}
                </div>
                {destination === "manual-notes" &&
                  <Link prefetch={false} href={`/listings/${encodeURIComponent(listing.id)}#manual-heading`}>Review posting notes</Link>}

                <div className="listing-card-actions">
                  <Link className="secondary-button" prefetch={false} href={`/listings/${encodeURIComponent(listing.id)}/edit`}>Edit</Link>
                  <span>{getListingAgeLabel(listing.createdAt)}</span>
                  <details>
                    <summary aria-label={`More actions for ${listing.title}`}>•••</summary>
                    <DeleteListingButton id={listing.id} version={listing.updatedAt} stayOnPage />
                  </details>
                </div>
              </article>)}
            </div>
          </InventoryPhotos>
          <nav className="inventory-pagination" aria-label="Inventory pages">
            {inventory.page > 1 ? <Link className="secondary-button" prefetch={false} href={inventoryHref(query, inventory.page - 1, status, destination)} aria-label="Previous inventory page">Previous</Link>
              : <span className="secondary-button" aria-disabled="true">Previous</span>}
            <span aria-current="page">Page {inventory.page} of {inventory.totalPages}</span>
            {inventory.page < inventory.totalPages ? <Link className="secondary-button" prefetch={false} href={inventoryHref(query, inventory.page + 1, status, destination)} aria-label="Next inventory page">Next</Link>
              : <span className="secondary-button" aria-disabled="true">Next</span>}
          </nav>
        </>}
      </> : null}
    </section>
  );
}
