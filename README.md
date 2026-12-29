# Marketplace Posting Assistant

**[V1 · Local listing preparation](docs/v1-readiness.md)**

Prepare one listing for multiple marketplaces, organize its photos and track where you posted it. When it sells, review the outstanding ads and take them down on each site yourself.

The local app uses Next.js, Better Auth, PostgreSQL and private photo storage. The [interactive sample](docs/private-preview.md) runs offline without an account or storage setup. Use the sample for presentations.

V1 includes an eBay preview. Automated eBay submission and photo transfer are deferred. The optional connected Reverb draft action remains separate from the local walkthrough. No marketplace publishing or public deployment is included.

**[See the illustrated two-minute demo](docs/demo/README.md)** · [Try the interactive sample offline](docs/private-preview.md) · [Rehearse database recovery](docs/release-operations.md)

**Start with the [system architecture guide](docs/architecture.md)** for the system map, database model, security boundaries and integration lifecycle. This README covers development and operations; the [Reverb guide](docs/reverb-drafts.md) covers provider-specific behavior. Stage 7 documents the implemented foundation without adding runtime features.

**[Take photos on your phone](docs/photo-first-capture.md)** · Group photos by item and use AirDrop or Files. With [private Wi-Fi transfer](docs/photo-first-capture.md#set-up-private-wi-fi) enabled, choose **New listing → Connect phone** on your Mac, scan once and send several items for review. The temporary inbox uses no third-party transfer service. Saving a listing with photos still uploads them to Vercel Private Blob. [Local photo storage on the Mac](docs/mac-photo-storage.md) is a proposal.

## One listing, several marketplaces

1. Open a saved listing and choose **Edit listing**. Select the destinations for local previews and photo folders. Save changes before downloading. Switching destinations keeps the other fields, stored photos and existing marketplace links.
   If another tab saved changes, **Review newer changes** lets you choose between competing edits. **Apply to editor** keeps the latest photos and combines unrelated edits. Save separately. Delete checks the version you saw and refuses stale requests. Unsaved edits remain in this tab only.
2. **Marketplace progress** shows saved facts. The Reverb card distinguishes a saved draft, a missing listing, conflicting records and an uncertain creation. If a request may have reached Reverb, wait for it to settle and use **Refresh Reverb Status**. Never resolve uncertainty by making a duplicate.
3. **Prepare eBay review** opens a local US offer preview. It does not check the seller or submit an offer. A separate, explicit readiness inspection is available on the preparation page. No automatic eBay photo transfer is enabled.
4. For a manual handoff, check the copyable marketplace preview, then use **Download Photo Bundle**. Inspect files for personal details and embedded metadata before sharing. The bundle preserves original saved bytes. Only the selected marketplaces get folders. If the ZIP is too large, choose each numbered part separately. [Limits and recovery](docs/photo-bundles.md).
5. For Craigslist, OfferUp and Facebook Marketplace, **Mark as posted** saves a private note after you post manually. Each site has a separate note. Check the site yourself before choosing **Clear note**. A local sale does not end ads. Deselecting a destination preserves its posting reminder.
6. Deleting a local listing removes local links. It does not remove remote drafts or listings. Review them first.

See the [V1 release checklist](docs/v1-readiness.md). [Replay the two-marketplace workflow with synthetic data](docs/isolated-walkthrough.md#one-listing-across-two-marketplaces). The [disposable offer operator](docs/ebay-disposable-offer-operator.md) is isolated from this workflow and requires separate approval.

## Architecture

```text
Authenticated user → database-validated server session
                                  ↓
                       ListingService(userId)
                                  ↓
                    Owner-scoped ListingRepository
                                  ↓
                          Drizzle / PostgreSQL
                         WHERE owner_id = userId

Canonical Listing → pure marketplace validation / draft mappers → previews
```

- `src/domain`: framework-independent Zod schemas, listing creation/update rules, USD Money, image metadata, and publication records. No React, Next.js, or database imports.
- `src/application`: validated use cases and a small listing repository contract. `server.ts` is the server-only composition root.
- `src/auth`: Better Auth configuration, GitHub OAuth client, and server-only session boundary. The test helper is separate and never imported by the application.
- `src/infrastructure/db`: PostgreSQL tables and lazy server-only connection pool. `drizzle/` contains committed, repeatable migrations.
- `src/infrastructure/repositories`: explicit row/domain conversion and transactional aggregate persistence. Database table types do not leak into domain or UI code.
- `src/app`: server-rendered inventory/detail/edit routes and server actions. Mutations validate untrusted input before persistence and return safe error messages.
- `src/features/listings`: existing form, dashboard, photo tooling, and marketplace previews. Forms wait for confirmed server success; failed requests do not report a successful save.
- `src/platforms`: pure, deterministic validation and draft mapping, with a central registry; no database or network dependencies.
- `src/storage`: isolated legacy browser compatibility utilities, used only for deliberate import—not normal persistence.

### Listing and publication records

`Listing` represents the item: title, description, asking price, optional acquisition cost/shipping rate, condition/category, attributes, marketplace preferences, timestamps, and `draft | active | sold | archived` lifecycle. `MarketplaceListing` represents one marketplace publication with its own status, external ID/URL, optional price override and publication/sync timestamps. Saving an item never claims it was published.

PostgreSQL stores three listing persistence areas, plus the auth library's `users`, `accounts`, `sessions` and `verifications` tables:

| Table | Contents |
| --- | --- |
| `listings` | Required owner foreign key, canonical fields, USD numeric amounts, lifecycle, JSONB attributes/preferences, selected marketplace enum array, timestamps |
| `listing_images` | Stable image ID, listing foreign key, storage provider/pathname, original filename, MIME, byte size, uploaded timestamp, unique ordered position, optional alt text |
| `marketplace_listings` | Publication ID, listing foreign key, marketplace/status enums, optional external details, price override and timestamps |

Foreign keys cascade on listing deletion. Image positions are unique per listing; publication foreign keys and inventory ordering are indexed. Database checks reinforce USD and finite positive/nonnegative money rules. JSONB keeps optional category details pragmatic without a dynamic schema engine; the domain schema validates their structure on writes and reads. Text IDs preserve valid historical local IDs. Numeric columns map explicitly to the existing JavaScript-number Money model, not an accounting/decimal arithmetic framework.

Creates and imports are transactional across all three listing tables. Ordinary product edits preserve images; dedicated image mutations serialize on the owned parent and advance its edit version. Edits use an expected `updatedAt` version to reject stale writes instead of silently losing changes. Import skips existing canonical IDs without overwriting them; conflicting child IDs roll back the batch. Normal deletion is permanent with confirmation, matching the existing workflow. No archive UI has been added.

### Authentication and authorization

[Better Auth](https://better-auth.com/docs/integrations/next) with its official [Drizzle adapter](https://better-auth.com/docs/adapters/drizzle) provides one GitHub OAuth flow and database-backed sessions. It fits the current App Router/PostgreSQL stack without custom password or session cryptography. Internal UUID user IDs—not email addresses or GitHub display names—own listings. Account linking and password authentication are disabled.

Every protected page and server action validates the session on the server. Services and repository methods require the trusted owner ID explicitly; browser-supplied ownership fields are stripped by validation. Inventory and individual reads filter by owner. SQL updates include owner, listing ID **and** expected timestamp; deletes include owner and ID. Image reads/mutations require both the owned parent and matching image/reservation. Publications remain aggregate-scoped. PostgreSQL requires a non-null owner foreign key and indexes owner/inventory ordering; deleting a user with listings is restricted.

**Knowing another listing UUID is insufficient to access it.** Foreign detail/edit IDs return the same not-found screen as missing IDs. Foreign updates use the same conflict response as missing/stale listings; deletes use the same not-found response. Imports skip existing IDs regardless of owner, revealing no owner or listing details and never transferring ownership.

The domain and marketplace mappers remain framework-independent; ownership is an application/persistence concern, not a client-editable product attribute. PostgreSQL RLS is not added: the trusted server database connection uses comprehensively tested owner-scoped repositories. Direct SQL access is privileged; any future entrypoint must keep this boundary. Cookie session caching is disabled so revoked sessions are rejected against PostgreSQL. Cookies are HttpOnly/SameSite=Lax and Secure for HTTPS origins. Callback origins are explicitly configured; library CSRF/origin checks remain enabled (including tests). Provider tokens are encrypted by the auth library. Unexpected auth/mutation failures return generic responses without SQL or credentials.

### Marketplace support

Each mapper exposes `validate(listing)` and `createDraft(listing)`. Incomplete listings can still be previewed; canonical validity and marketplace readiness remain separate.

- eBay retains its 80-character title rule, 24-image limit, formatted description, and notes.
- Reverb checks brand, model, category, title, description, positive price and shipping rate (zero shipping is valid).
- Craigslist and the combined OfferUp/Facebook preview retain their existing formatting/validation.

Category suggestions in manual previews remain scaffolding. The separate Reverb integration retrieves authoritative taxonomy and conditions; no network code was added to the pure mappers. There is no background synchronization or live publishing.

### Reverb draft creation and management

Connect your own Personal Access Token at `/settings/integrations/reverb`, then open a saved listing's Reverb page and explicitly **Load Reverb Options**. Select real category/condition identifiers and shipping, review the exact meaningful fields, and explicitly confirm **Create Reverb Draft**. Both server layers force `publish=false`. The default environment is Sandbox; Live mode is prominently labeled and is not permission to test against a live account.

Page rendering reads only local state. **Refresh Reverb Status** explicitly checks the remote SKU; **Delete Reverb Draft** revalidates identity and draft state before deleting remotely and confirming absence. Local listings/photos remain. A confirmed missing draft can be deliberately recreated, while an unconfirmed ambiguous POST remains blocked from unsafe retries. Non-drafts, duplicate SKU matches and identity conflicts require management on Reverb. Migration `0005_reverb_draft_management.sql` adds nullable provider state/check time and short management leases; there is no polling or remote content update.

Tokens require `public`, `read_listings`, `write_listings`, and `read_profile` (shop identity/profiles). PostgreSQL stores only AES-256-GCM encrypted credentials under a dedicated server key. Owner-scoped short transactions coordinate reviews/attempts and publication identity; all Reverb network calls and private photo signing run outside transactions. Stable SKU lookup with `state=all` reconciles retries before any POST. Temporary private photo URLs expire after 15 minutes and are never persisted or returned in reviews. Before signing, an owner-scoped boundary durably retains each source Blob through that expiry plus a one-minute margin. Image/listing removal stays immediate in the app, but physical deletion waits in the cleanup ledger so concurrent deletion cannot interrupt Reverb ingestion. Apply migration `0004_provider_image_retention.sql` and use the existing operator cleanup command for deferred objects. Existing 60-second browser reads are unchanged and do not extend retention.

See [Reverb architecture, setup, failure policy and Sandbox smoke procedure](docs/reverb-drafts.md). Migration `0003_flawless_lyja.sql` introduced encrypted connections, focused draft-attempt records, and provider environment/shop context to `MarketplaceListing`; it did not add a second publication model. Add `REVERB_ENVIRONMENT=sandbox` and a securely generated `REVERB_CREDENTIAL_ENCRYPTION_KEY` to ignored server configuration. Real Sandbox draft creation, private photo ingestion, explicit shipping rates, duplicate reconciliation and remote draft deletion passed on 2026-10-24. PR #6 additionally verified passive-page zero traffic, refresh, app-driven deletion, recreation and external-deletion detection on 2026-10-25; disposable data was cleaned up after image retention expired. CI continues to use isolated fakes.

## Routes and images

### eBay Sandbox connection foundation

`/settings/integrations/ebay` uses explicit authorization-code OAuth, not a PAT form. It adds one-use session/owner-bound state, independently encrypted access/refresh tokens, refresh leases/version fencing and read-only authenticated Trading GetUser identity verification. Passive navigation makes no provider request. The registered accepted/declined routes use trusted `https://127.0.0.1:3000`; `npm run dev:https` binds only to that loopback origin with an approved certificate outside Git. HTTP development remains available with matching auth configuration.

See [eBay HTTPS, security boundaries and acceptance evidence](docs/ebay-oauth.md) before configuring credentials or certificate trust. Real Sandbox Seller A/B OAuth, distinct stable identities, refresh, disconnect/reconnect and cancellation passed. Real cross-application-owner OAuth remains untested; automated owner-isolation tests passed, and real two-owner validation is deferred to a later multi-user or deployment-readiness milestone. New real consent/token tests still require separate authorization. The ordinary app keeps eBay inventory, offer, media, listing and policy writes disabled. See the [isolated acceptance results](docs/v1-readiness.md#ebay-acceptance-and-limits). Migration `0006_broken_warbird.sql` adds owner-scoped `ebay_connections` and `ebay_oauth_states` without changing existing listing/Reverb data.

### Read-only eBay preparation

From a saved draft, choose **Prepare eBay review** to see a [local unpublished offer preview](docs/ebay-preparation.md#unpublished-offer-preview-without-a-connection) without photos or an eBay connection. It creates no remote inventory item, offer or listing.

Open `/listings/[id]/ebay` and explicitly load categories, browse to a verified leaf, select an allowed used condition and provide required item aspects. **Prepare eBay review** refreshes authoritative metadata and validates a pure review with a stable SKU, positive USD decimal price and quantity one. Page navigation and ordinary saves make no provider calls. This first Stage 9B slice uses a server-only base-scope application token for metadata; seller OAuth scopes are unchanged. It exports no photos, stages no inventory and creates no publication record. See [preparation boundaries and remaining dependencies](docs/ebay-preparation.md).

The separate [internal Inventory Item planner](docs/ebay-inventory-planner.md) reuses that mapping for a local item draft, ordered logical photos and explicit snapshot/media blockers. Pure preflight, reconciliation and cleanup decisions retain ownership, uncertainty and external-client race warnings. It has no route, UI, persistence or provider gateway; `canStage` and `canDelete` stay false. It neither admits real media nor stages/deletes Inventory Items.

**Check eBay Seller Readiness** explicitly reads existing Sandbox registration, policy enrollment, EBAY_US policies and inventory locations. Its separate **Authorize read-only seller checks** flow requests only account/inventory read scopes and preserves an existing connection through failed/cancelled upgrades. Confirmed lack of business-policy enrollment skips policy GETs and still checks inventory locations. Policy availability distinguishes validated collections (including empty ones), not enrolled, provider ineligibility and unknown failures; unavailable groups cannot be selected. Reads do not prove Inventory write eligibility. Choices remain temporary, with no automatic account changes or remote creation. The real read-only grant/identity and bounded unenrolled/empty-location readiness, refresh and runtime privacy checks passed locally; real enrolled-policy and nonempty-location coverage remains pending. Apply migration `0007_goofy_famine.sql` before using the new flow. See [seller readiness and permissions](docs/ebay-seller-readiness.md) and the [future EPS/Inventory plans](docs/ebay-next-slices.md).

The internal [normal-media SQL hardening](docs/ebay-normal-media-sql-hardening.md) adds migration `0015_normal_media_authorization.sql`, immutable consumed-action bindings and one original authorization ceiling. Positive fake transitions require current owner/session/media-grant context after lock waits; late evidence remains conservative. Historical deadlines are not backfilled. This source change does not apply a development migration or enable transport, real admission or Inventory operations.

### Listing routes

**Validate photo N** on an owned listing's eBay page explicitly checks saved private JPEG/PNG bytes and source retention. It never requests new eBay permissions or uploads to EPS. Normal builds keep real upload hard-disabled. An isolated test-build-only simulation sends a generated PNG to a loopback fake and exercises migration `0008_ebay_media_attempts.sql`: durable pre-send fencing, strict synthetic response validation and partial/residual evidence surviving product deletion. It never exports private originals or claims sanitizer/provider acceptance. Support confirms a Sandbox create response supplies JSON image URL/expiration and Location identity; **getImage is unavailable in Sandbox**, so the earlier mandatory readback/recovery assumption is superseded. Actual returned URL formats, ingestion and real transport remain gated; accepted local derivative defaults do not approve provider wiring. See [private-photo preparation, simulation and real acceptance requirements](docs/ebay-private-media.md).

The [isolated walkthrough](docs/isolated-walkthrough.md) replays creation/editing, private photos, local previews and explicit eBay preparation with synthetic accounts and loopback fake providers. It includes keyboard focus, narrow layouts and local-only behavior. The [accepted local photo-export defaults](docs/photo-export-privacy.md) now have an [internal server-only derivative boundary](docs/photo-derivatives.md): separate Q95/4:4:4 JPEG or lossless adaptive PNG, bounded metadata classification, orientation/sRGB handling and inspected final bytes. It has no route, server action, download UI or provider consumer. Existing reads/validation/bundles/Reverb and private originals remain unchanged; real EPS is disabled.

`/` redirects to `/listings`. `/sign-in` offers GitHub sign-in; `/api/auth/[...all]` hosts the auth library handlers. Inventory is at `/listings`; creation at `/listings/new`; detail/previews at `/listings/[id]`; editing at `/listings/[id]/edit`. All listing routes and create/update/delete/import actions require a server-validated session; unauthenticated requests redirect to sign-in. Data is server-rendered; forms, confirmation, clipboard/preview navigation and file selection are client interactions. The account name and sign-out button are the only account UI. Sign-out revokes the current session and performs a full navigation to clear user-specific router state.

### Inventory title search

Choose **Local status** on a saved listing, then **Save local status**. Draft, active, sold and archived track your own inventory. You can change them again without removing any photos or marketplace history. Marking an item sold or archived prevents preparing a new Reverb draft. It cannot recall a request already sent. Check outstanding drafts and end any live listings separately. Only local drafts can preview a new eBay offer.

Listing Studio shows local status counts across all matching pages. Active + draft value adds the USD asking prices of those two groups only. It excludes sold and archived items. Marketplace badges show selected destinations. Open **•••** for deletion and confirm before removing anything.

Choose **Show photos** to load the first available private upload per card on demand. This may transfer full original files. Changing filters or pages resets this option. Import from browser storage is below the results.

Use **Search inventory titles** and submit **Apply filters** (or Enter). Matching is a case-insensitive, literal substring of persisted titles only: `%`, `_`, backslashes and quotes are text, not search operators. Surrounding whitespace is trimmed; an empty query shows owned inventory within the selected filters. Under **Marketplace filter**, choose a site to match a saved preference, regardless of posting status. Choose **Has manual posting notes** to find reminders across all manual sites. Combine this with **sold** or **archived** to follow up even after deselection. The limit is 100 UTF-16 code units, matching HTML `maxlength`; some emoji use two. Overlong, repeated or control-character queries show an editable error without executing a partial search.

The URL can contain `q`, `status`, `destination` and `page`, as in `/listings?q=guitar&status=sold&destination=offerup&page=2`. Each page contains at most **25 listings**, newest first with ascending listing ID as the timestamp tie-breaker. Search submission and **Clear filters** start at page 1; Previous/Next preserve all three filters. Copied URLs, reload and Back/Forward reproduce that selection. Invalid, repeated, nonpositive or unsafe page numbers normalize to page 1; valid pages beyond the matching count clamp to the last page. Dashboard deletion preserves the search and returns an emptied final page to a valid page. Counts say **matching** when filtered and **total** otherwise; empty inventory and no matches have separate messages.

PostgreSQL applies the authenticated owner, title, status and destination predicates to both count and page in one short read-only repeatable-read transaction. The manual notes filter checks whether at least one matching note exists. Only card summaries are returned; images, publications, descriptions, credentials and private paths are not hydrated. Full detail/edit/media/provider reads are unchanged. A snapshot is consistent within one request, not across separate visits while inventory changes. Dashboard links disable speculative detail prefetch; search/pagination do not request marketplace or private-image data. See [inventory query boundaries and scaling limits](docs/architecture.md#inventory-summary-reads).

**Vercel Private Blob stores bytes; PostgreSQL stores authoritative image metadata and order.** Save a listing first, then upload photos. Images survive reload. Earlier/Later controls reorder without re-uploading; Remove persists deletion. Photo bundles fetch durable images on demand. Global `SessionPhotos` and obsolete session-only ordering were removed; client state is limited to conversion/upload and UI feedback. Legacy filename entries clearly show that bytes are unavailable and are omitted from bundles.

Photo bundles are planned before downloading: at most **32 MiB of unique needed photos** and **64 MiB for the complete ZIP**, including repeated marketplace payloads and headers. Unused photos are not fetched; needed bytes/CRCs are reused. Progress, cancellation, timeout and download cleanup are described in [photo bundles](docs/photo-bundles.md). These are application limits, not provider requirements or guaranteed safe memory thresholds on every device. Current bundles preserve original image bytes; they do not use the internal derivative boundary.

### Private media boundary

```text
Authenticated user → owner-scoped listing
                         ├── prepare exact-path signed PUT → Vercel Private Blob
                         └── verify uploaded object → PostgreSQL metadata

GET /api/listings/[id]/images/[imageId]
  → database-validated session → owner + parent/image lookup
  → short-lived signed GET redirect → Vercel Private Blob
```

`ImageStorage` is a focused application interface; `VercelBlobImageStorage` contains all provider calls. SDK **@vercel/blob 2.8.2** uses `issueSignedToken` + `presignUrl`, `head`, bounded-prefix private `get`, and `del`. Each operation passes configured credentials explicitly: a complete OIDC pair (`BLOB_STORE_ID` + `VERCEL_OIDC_TOKEN`) is preferred, otherwise a configured server-only `BLOB_READ_WRITE_TOKEN` is used. Missing/malformed configuration fails before SDK access. The adapter and operator cleanup never invoke implicit OIDC/CLI/Keychain discovery or refresh, and a rejected explicit credential does not trigger another credential mode. Configuration is resolved lazily per operation; both finalization requests share the same credential context. `presignUrl` uses the explicitly issued delegation, never a raw server credential. Marketplace mappers still consume stable domain metadata, never storage clients.

The server generates a random image UUID and sanitized `images/{imageId}/{filename}` pathname. A **five-minute** reservation scopes one PUT to that exact path, MIME and declared maximum size, with overwrite and random provider suffixes disabled. The browser receives only a ready signed URL—not signing material or a full credential. Finalization rechecks ownership, expiry, object existence, exact size/type/path and image magic bytes before committing metadata. Repeated finalization is idempotent; ordinary form saves/imports cannot attach Blob paths.

Reads issue **60-second** signed GETs with private/no-store redirect headers and no referrer. Images bypass Next's shared image optimizer (`unoptimized`). Expiring URLs are never stored in PostgreSQL. Knowing a pathname or image ID is insufficient. Signed URLs are temporary **bearer capabilities**: authorized recipients can share one until expiry, downloaded bytes cannot be revoked, and sign-out/deletion cannot instantly revoke an issued URL. Logs/proxies must redact query strings. The Retry image control requests fresh access.

Limits: **40 images/listing** including legacy entries and unexpired reservations; **10 MiB/image**; filenames up to **255 characters**; JPEG/PNG/WebP only. HEIC/HEIF converts to JPEG before upload with accurate filename/type; conversion input is also capped at 10 MiB. SVG/GIF/BMP are not accepted. Signature checks are not full decoding, malware scanning, EXIF removal or decompression-bomb protection. Images get immutable paths rather than overwrites.

### Migration, consistency and cleanup

Migration `0002_glorious_thaddeus_ross` backfills historical JSON filename sources into explicit relational columns before removing the old column. IDs, names, positions and alt text survive. Domain sources discriminate `filename` from `vercel-blob`; no bytes are invented or matched by filename. Re-upload originals and remove obsolete entries deliberately. Image ownership derives from its parent, with no redundant owner column.

Two small support tables hold `image_uploads` reservations and an `image_cleanup` retry ledger. Parent-row locking serializes capacity checks/order/delete; positions remain unique through transactional metadata replacement. Reservations expire after five minutes and are not visible saved images. Each reservation creates cleanup intent. Finalization resolves the owned reservation in a short transaction, verifies the object **outside any database transaction**, then locks/rechecks ownership, expiry and all verified metadata against the reservation in a new short commit transaction. That commit inserts metadata, removes reservation/cleanup records and advances the listing version. Concurrent finalizers recognize an already committed image without inserting duplicates. Provider checks have bounded timeouts; no cross-system ACID guarantee is claimed.

If verification/DB finalization fails, compensation cancels the owned reservation and best-effort deletes the new object. A committed-image check prevents deleting a successful image after an ambiguous commit response. If PostgreSQL is unavailable, the ledger remains for retry. Image/listing deletion first commits metadata removal plus cleanup intent, then attempts Blob deletion using paths from trusted owned database records, including pending uploads. Objects with active provider-ingestion retention are excluded from immediate deletion and queued until at least their retained deadline, which survives parent deletion in the ledger. Failure leaves an orphan rather than a visible image pointing to missing bytes. Warnings never include raw provider errors, secrets or signed URLs.

Cleanup records remain until upload capabilities expire plus a one-minute grace period—even after successful immediate deletion—to handle PUT replay. Run **`npm run images:cleanup`** explicitly with the intended database and matching Blob credentials. It processes at most 100 due entries: a short transaction refuses referenced images or reservations still within expiry/grace and claims an entry by advancing `notBefore` one minute; Blob deletion runs **outside the transaction**; a short completion transaction rechecks the lease, references and expiry before removing the entry/expired reservation. Failure or interruption leaves the lease for retry after it expires. A requeued or newer worker's entry is not removed by an older completion. Repeat until drained. This is an operator command, not an HTTP endpoint, queue or scheduled job. Abandoned uploads require this command. Back up/manage database and storage together; no bucket-wide deletion is performed.

### Vercel setup (outside CI)

1. Create/connect a **PRIVATE** Blob store to the Vercel project. Use separate disposable development/preview resources from production and verify environment access.
2. Run `vercel link`, then `vercel env pull .env.local`. Back up existing local settings first: pulling can replace that file. Keep PostgreSQL and GitHub auth configured too.
3. Configure server-only `BLOB_STORE_ID` and `VERCEL_OIDC_TOKEN` explicitly. Local OIDC expires; provisioning a fresh token through an approved development process (for example, `vercel env pull .env.local`) is separate from an image operation. The application does not discover or refresh it. For a bounded experiment, stop on missing/expired credentials rather than repairing them during the run. Never commit pulled files.
4. If local OIDC is unavailable, put `BLOB_READ_WRITE_TOKEN` only in ignored server-side configuration, never `NEXT_PUBLIC_`, client code, logs or PRs.
5. Apply migrations, sign in and test a disposable listing's upload/read/reload/delete with the matching private store. This repository provisions no Vercel infrastructure.

References: [SDK/authentication](https://vercel.com/docs/vercel-blob/using-blob-sdk), [private storage](https://vercel.com/docs/vercel-blob/private-storage). PR #4 passed a real development PRIVATE Blob smoke test (upload, durable read, reorder, deletion, cleanup and transaction boundaries) before merging. PR #5 separately verified real Reverb Sandbox ingestion of two temporary private photo URLs on 2026-10-24.

### Storage tests

Unit/adapter tests mock the narrow SDK boundary; additional actual-SDK tests use synthetic credentials and an in-memory dispatcher with external connections disabled. The SDK is inlined by the unit-test runner so its transitive discovery helper is intercepted; a deliberately implicit negative control proves that interception works. Application/repository tests use deterministic in-memory bytes with real PostgreSQL ownership. Browser tests use a separate loopback capability server; no real Blob account or credentials are required.

Only an explicit `MARKETPLACE_TEST_BUILD=1` build aliases the adapter to test storage, outputs `.next-test`, and requires a loopback `_test` database with no Vercel environment. Normal builds always resolve the real provider; setting test flags on a normal production artifact does not replace it. The test provider additionally requires a random per-run secret. There are no test upload/read/auth-bypass routes in the production app. Playwright creates genuine database sessions through its test-process-only auth helper. The test server must never be deployed.

## Import existing browser listings

Use **Import local listings** on inventory. Nothing imports or deletes automatically. The compatibility reader validates V2 records or converts V1 records when no V2 key exists; malformed canonical records are skipped. Optional malformed legacy purchase/shipping money is omitted, known marketplace names normalize, unsupported publications are skipped, valid publication details survive, and invalid optional publication timestamps are omitted.

The server validates the batch again and imports up to 100 valid records transactionally into the **currently authenticated account**, reporting imported/skipped counts. Payloads cannot set the owner or attach Blob paths: local import accepts filename-only images. Repeated imports and IDs belonging to other accounts are skipped without overwrite or claim. Failure leaves the database batch and original local data unchanged. Existing V1/V2/recovery storage keys are never changed by this flow. On a shared browser, local records belong to that browser profile, not an auth account: review them before deliberately importing into the signed-in account.

Browser storage is origin-specific. To import from a previous Vite origin such as `http://localhost:5173`, run this app at **that exact host and port** in the same browser profile (for example `npm run dev -- --hostname localhost --port 5173`), set `BETTER_AUTH_URL` to that origin and configure the corresponding GitHub OAuth callback. A different host, port or protocol cannot read those records. Back up important browser data first. Cross-origin export/import and batches above 100 are deferred.

## Development

Use Node.js 24 (`.nvmrc`), npm, and PostgreSQL 18. Docker Compose provides a small local database; an existing private development PostgreSQL instance also works.

```sh
npm ci
cp .env.example .env.local
docker compose up -d
npm run db:migrate
# Configure GitHub OAuth and the auth secret as described below before signing in.
npm run dev
```

Open `http://127.0.0.1:3000`. `DATABASE_URL` is server-only; never prefix it with `NEXT_PUBLIC_` or commit real credentials. The example credentials are deliberately disposable/local. The Compose volume preserves development data across restarts. No seed is required: create items in the form.

### Local GitHub sign-in setup

1. Create a development [GitHub OAuth app](https://better-auth.com/docs/authentication/github). Set its homepage to `http://127.0.0.1:3000` and authorization callback to `http://127.0.0.1:3000/api/auth/callback/github`.
2. Put its `GITHUB_CLIENT_ID` and `GITHUB_CLIENT_SECRET` in ignored `.env.local`. Generate a unique `BETTER_AUTH_SECRET` locally with `openssl rand -base64 32`; keep it secret and stable across restarts. Do not paste credentials into issues, PRs or logs.
3. Set `BETTER_AUTH_URL=http://127.0.0.1:3000`. This exact origin must match the browser URL and registered callback. HTTP is accepted only for loopback development; other origins require HTTPS. Never derive trusted origins from arbitrary request headers.
4. Apply migrations, start the app and use **Sign in with GitHub**. The first sign-in creates a stable internal user but **does not claim old database listings**. There is no email/password signup or admin UI.

All four auth variables and `DATABASE_URL` are server-only; no `NEXT_PUBLIC_` secrets. CI uses fake OAuth configuration and genuine local database sessions, not these credentials. Builds do not require a live database or auth secrets.

### Optional phone transfer

Wi-Fi transfer is **off by default**. Leave the editor and `BETTER_AUTH_URL` on loopback. To opt in, [configure the Mac’s private IPv4 address and trusted certificate](docs/photo-first-capture.md#set-up-private-wi-fi) using `LISTING_STUDIO_PHONE_IP` and `LISTING_STUDIO_PHONE_TLS` in `.env.local`. Only **Connect phone** starts the separate HTTPS receiver. The single-use QR expires after two minutes. Save copies of the packs before the temporary inbox expires 30 minutes after pairing.

### Existing pre-auth database listings

Back up the database before applying migration `0001_famous_harrier`. It preserves existing listing IDs, fields, images and publication records under the reserved, non-login `legacy-unclaimed` holding identity, then enforces the owner foreign key and NOT NULL constraint with **no default owner**. Normal service/repository calls reject the holder; database constraints prohibit its sessions and provider accounts. Old inventory is intentionally invisible until a trusted operator explicitly assigns it—never to the first person who signs in.

For a trusted single-owner development database:

1. Apply migrations and sign in with the intended GitHub account.
2. Using a trusted local database connection or Drizzle Studio, inspect `users` joined to `accounts` (`provider_id = 'github'`) and verify the intended GitHub provider account ID. Record its internal `users.id`. Do not infer ownership from a browser payload or email alone.
3. Review/back up **all** rows whose `owner_id = 'legacy-unclaimed'`. The following command claims that entire pre-auth set, not selected rows; do not use it on mixed-owner historical data.
4. Run `npm run db:claim-legacy -- --owner INTERNAL_USER_ID --confirm-all-legacy` with the intended development `DATABASE_URL`.

The offline script requires an existing GitHub-backed user, changes only holding-owner rows in one transaction, advances their edit versions, and leaves already-owned records/children intact. Repeating it claims zero rows. There is no HTTP claim endpoint, automatic login hook, or admin privilege in the app. Mixed-owner historical data needs a separate reviewed migration; it is safely retained in the meantime. This database claim is separate from deliberate browser localStorage import.

```sh
npm run db:generate  # Generate a committed migration after a schema change
npm run db:migrate   # Apply pending migrations; safe to repeat
npm run db:studio    # Optional local database inspection
npm run build
npm start           # Serve the production build on loopback
```

Migration tools load `.env.local` then `.env`; deployment operators should supply `DATABASE_URL` securely. Apply migrations before running a new application version. Never use schema push or manual production edits as a replacement for committed migrations.

## Validation

Tests use a **separate disposable database**, never the development database. Create it once for Compose:

```sh
docker compose exec postgres createdb -U marketplace marketplace_test
npx playwright install chromium
```

Set `TEST_DATABASE_URL` as shown in `.env.example`. Database tests refuse URLs whose database name does not end in `_test`; this guard is not a substitute for choosing a disposable database. Tests migrate it and clean up their own fixture records without truncating unrelated tables. The historical-data migration/claim test uses a separately generated schema. E2E builds an isolated `.next-test` production-mode server on port 3100 plus a disposable loopback storage server on port 4311, never a running development server.

Only the isolated test build includes [simulated unpublished offer creation and recovery](docs/ebay-preparation.md#exercise-an-unpublished-offer-locally). Its `offer_test` schema retains synthetic attempt history and unresolved test records for the life of the disposable database. The ordinary app has no simulated or real offer creation action.

Auth tests use the library's documented [test utilities](https://better-auth.com/docs/plugins/test-utils) only in the test process to create real database sessions and signed cookies. Production configuration has no test plugin or login bypass. An ephemeral secret is shared with the E2E server; no personal GitHub/OAuth account is used. Integration tests cover absent/tampered/expired/revoked sessions, CSRF/callback rejection, OAuth initiation, two-user guessed IDs, spoofed owners, child-ID collisions, import retries and stale edits. Browser tests cover authenticated create/reload/edit/previews/delete/import, sign-out and unauthenticated/foreign routes. Real GitHub OAuth consent/token exchange and database-backed session persistence across reload passed during the development Private Blob integration smoke test, using the local application and a development OAuth app—not a production deployment. CI deliberately does not contact GitHub.

```sh
npm run lint
npm run typecheck         # Next route generation + strict TypeScript
npm test                  # Domain, mappers, compatibility, service and React tests
npm run test:integration  # Real PostgreSQL repository/migration/constraint tests
npm run build
npm run test:e2e          # Builds isolated test app; Chromium workflows
npm run check            # All of the above, including production build and E2E
```

GitHub Actions uses an ephemeral PostgreSQL service for pull requests and pushes to `main`/`tbryant/dev`. It runs install, lint, typecheck, unit tests, integration tests, production build and Chromium E2E. Failure traces are retained briefly. No personal database or deployment credentials are used.

The manual tool's [local-only session handoff checks](docs/local-session-handoff.md) use owner-controlled native paste, never a clipboard bridge. Their automated no-echo/restoration regression uses Python 3's standard-library POSIX PTYs (available in CI); no additional Python packages are needed. Synthetic tests do not substitute for a verified live native handoff.

Separately approved image diagnostics may instead use the [local browser operator](docs/local-browser-image-operator.md), which authenticates ordinary same-origin requests through the existing HttpOnly session. It is unavailable outside its exact reviewed local activation, durably consumes consent/fixture/run steps, and never enables normal EPS, real admission or Inventory writes. The fixed [maximum-field diagnostic profile](docs/ebay-maximum-image-diagnostic.md) preserves the primary profile and all frozen visual checks. Migration0014 requires separate development authorization; implementation/tests alone authorize no live experiment.

The internal [fake-only usable-media assessment](docs/ebay-fake-usable-media-assessment.md) separates synthetic response provenance, full image validation, resource identity, consumer/field eligibility and current context. It accepts opaque proofs rather than validation flags, models bounded local facts, and writes no receipt or association. The [reviewed admission proposal](docs/ebay-usable-media-admission-design.md) retains the remaining real contract/storage/security gates. Normal transport, real admission and Inventory writes stay disabled.

The lockfile uses Next.js 16.4.6. See the [framework security maintenance record](docs/framework-security-maintenance.md) for the official patched-version selection, application exposure assessment and historical startup-notice behavior. Security assessment remains enabled; an interrupted aggregate command is not a successful check.

Validation covers domain/component/adapter tests, real PostgreSQL ownership/storage/Reverb/OAuth lifecycle tests and Chromium workflows. The inventory workflow checks literal search, URL pagination/history, owner isolation, final-page deletion, keyboard/narrow layouts and zero marketplace/private-image traffic. The image workflow uploads two fixtures, reloads, checks decoded images, reorders/reloads, removes/reloads, downloads a bundle and deletes the listing. The additional ZIP workflow checks cancellation, navigation, click-failure recovery, Unicode names and independent archive integrity. It also checks foreign and unauthenticated image reads. The Reverb workflow uses a secret-protected local fake on port 4312: connect, explicitly load options, create, refresh, delete and recreate, plus zero traffic on passive navigation or ordinary saves. Seven eBay workflows use a separate fake on port 4313 for callback/denial/replay, connection/reload/refresh/disconnect, ownership, browser privacy, explicit read-only metadata preparation, read-only permission upgrades, seller prerequisites, private-photo validation without export and the keyboard/mobile walkthrough. The separate media simulation workflow verifies one fake POST, zero getImage calls, persistent fencing across reload/Save/deletion and browser privacy; normal builds remain disabled. Real provider credentials are not used in CI. Production never resolves test gateways. Exact final results are recorded in the PR.

## Intentionally deferred

Broader export/backup UX, live publishing, other marketplace clients, background synchronization and product polish remain separate work. Inventory title search, local status and destination filtering and 25-row server pagination are implemented; full-text search, additional filters and large-scale cursor/search infrastructure are not included. No teams, roles/admin UI, billing, AI, queues, Redis, public deployment or desktop/mobile packaging are included. Auth rate limiting is in-process; multi-instance rate limits, sanitized operational monitoring, secret rotation, session/token housekeeping and public-launch configuration need a later operational pass. Signing out revokes the current session, not every device. There is no account-deletion UI. Account-wide media quotas, automated cleanup scheduling, image scanning, wiring derivatives into export/provider flows and streaming large ZIP bundles remain deferred. PR #6 already delivered manual Reverb status refresh, reconciliation, safe draft deletion, recreation and external-deletion detection. Background synchronization, remote content updates and broader operational tooling remain deferred; ordinary local edits are not pushed to Reverb.

The November 17, 2026 scoped dependency maintenance reduces the npm audit from 17 entries (13 moderate, four high) to **four moderate entries**, all in the unchanged legacy Drizzle/esbuild chain. Compatible lint-tool updates and one version-scoped CLI-config patch remove the minimatch and Vercel-chain Zod reports. The [dependency review](docs/dependency-audit.md) records reachability, compatibility checks and production packaging limitations, including a separate embedded Next.js Zod concern that npm audit does not inventory. The tree is not claimed vulnerability-free; no forced fix or breaking downgrade is applied. Keep tooling local and review the production artifact before any public launch.
