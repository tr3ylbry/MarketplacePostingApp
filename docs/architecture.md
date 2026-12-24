# System architecture

Marketplace Posting Assistant keeps one owner-controlled inventory and turns each item into marketplace-specific drafts. It is a Next.js application backed by PostgreSQL, with private image bytes in Vercel Blob. Reverb supports explicit draft creation, status checks, recovery and deletion. eBay supports local-only Sandbox seller connections and read-only category/aspect/condition preparation alongside its preview mapper. Craigslist, OfferUp and Facebook Marketplace support local previews and owner-entered posting notes.

This describes the V2 foundation, accepted Stage 9A local-only Sandbox OAuth and the first read-only Stage 9B slice. Real Sandbox Seller A/B authorization and stable distinct identities passed; real cross-application-owner OAuth remains deferred, with automated isolation coverage. This is not an Inventory API or public-launch design. Development validation uses a local application, GitHub OAuth, a development PRIVATE Blob store and Sandbox providers. There is no live-publishing action, background synchronization or application deployment automation.

## System map

```text
Browser
  ├─ GitHub sign-in → Better Auth → PostgreSQL sessions
  └─ Next.js pages / explicit server actions
       ↓ session-derived owner + validated input
     Application services
       ├─ owner-scoped repositories → Drizzle → PostgreSQL
       ├─ image storage boundary → Vercel PRIVATE Blob
       ├─ Reverb gateway → Sandbox (default) or configured Live host
       └─ eBay OAuth / GetUser / read-only metadata → Sandbox only (explicit actions)

Canonical Listing → pure marketplace mappers → preview fields / warnings
```

The arrows separate responsibilities, not independently deployed services. This is one application with small interfaces; it does not use microservices or a generic repository framework. Browser uploads go directly to Blob using a server-authorized capability. Reverb HTTP requests originate only from the server.

| Layer | Responsibility | Source |
| --- | --- | --- |
| Domain | Canonical data, USD Money, schemas and normalization; no React, Next.js or database dependency | [domain](../src/domain/) |
| Marketplace mappers | Pure validation and deterministic preview mapping; no network or persistence | [platforms](../src/platforms/) |
| UI / request boundary | Server-rendered reads, interactive forms, session checks and server actions | [app](../src/app/), [features](../src/features/) |
| Application | Listing, image and Reverb use cases; repository/gateway contracts | [application](../src/application/) |
| Infrastructure | SQL, row/domain mapping, provider HTTP and credential encryption | [infrastructure](../src/infrastructure/) |
| Compatibility | Validated V1/V2 browser data conversion for explicit import only | [storage](../src/storage/) |

[server.ts](../src/application/server.ts) and [reverbServer.ts](../src/application/reverbServer.ts) are server-only composition roots. They connect use cases to concrete infrastructure without importing those implementations into domain models or React forms.

## Data ownership and state

PostgreSQL is the source of truth for inventory, ownership, image metadata and saved integration state. Blob stores image bytes. Reverb is authoritative for its remote resource; a saved provider state is only the result of the last explicit check, not a live mirror.

Three states must not be conflated:

| Concept | Meaning | Example |
| --- | --- | --- |
| `Listing.status` | Local item's lifecycle | `draft`, `active`, `sold`, `archived` |
| `MarketplaceListing.status` | Generic publication record, including manually imported history | `draft`, `ready`, `published`, `sold`, `error`, `needs-renewal` |
| `providerState` / `providerCheckedAt` | Last observed provider state and actual check time | Reverb `draft`; application sentinel `missing`; null when unchecked |

A local save does not publish or update anything remotely. A generic `published` history record is not proof of a recent provider check. Non-draft Reverb states are retained as bounded provider values, not guessed mappings to “published.”

### Relational model

The [Drizzle schema](../src/infrastructure/db/schema.ts), [auth schema](../src/infrastructure/db/authSchema.ts) and [committed migrations](../drizzle/) define these areas:

| Tables | Purpose / relationship |
| --- | --- |
| `users`, `accounts`, `sessions`, `verifications` | Better Auth identities, OAuth accounts and database-backed session lifecycle |
| `listings` | Canonical item with required `owner_id` referencing the internal user |
| `listing_images` | Ordered child metadata: legacy filename or durable Blob pathname; optional provider-retention deadline |
| `marketplace_listings` | Child publication records, external identity and environment/shop context, last known provider state |
| `image_uploads` | Expiring upload reservations, not visible saved images |
| `image_cleanup` | Path-keyed deferred deletion ledger; intentionally survives parent deletion |
| `reverb_connections` | One encrypted credential and validated shop identity per owner/environment |
| `reverb_draft_requests` | Version-bound review, create lease and durable attempted-POST fence |
| `reverb_management_leases` | Short-lived coordination for explicit refresh/delete, not a job queue |
| `ebay_connections` | Owner-scoped Sandbox seller identity, encrypted access/refresh tokens, version and refresh lease |
| `ebay_oauth_states` | Hashed one-use session/owner/config-bound OAuth state with expiry |
| `ebay_media_attempts` | Simulation-only source/export identities, pre-send fence and response/residual evidence; no product-parent cascade |
| `ebay_real_media_attempts` | Separate Sandbox context/content fences, claim revisions and immutable send intent; owner RESTRICT |
| `ebay_real_media_receipts` | Append-only normalized evidence; real admission closed, synthetic contract only in isolated disposable databases |
| `ebay_real_media_associations` | SQL-guarded current product bindings; only these associations cascade with product/connection deletion |

Listing children cascade on local deletion; cleanup intent is captured before that cascade. Deleting a user with listings is restricted. Image positions are unique within each listing, and durable paths are unique across images; foreign keys, indexes and checks reinforce ownership relationships, ordering, USD and finite amount constraints.

Optional item attributes and marketplace details use validated JSONB rather than one table per attribute. Money amounts use PostgreSQL numeric columns mapped explicitly to the domain's JavaScript-number model; this is not an accounting system. Text IDs preserve valid historical local identities. Ownership stays in the application/repository boundary, not a client-editable product attribute.

Creates/imports write the aggregate transactionally. Ordinary edits preserve images and require the expected `updatedAt` version; stale saves fail instead of overwriting newer changes. Image operations lock the owned parent briefly, maintain ordering and advance that version. Row/domain conversion is explicit in [listingMapping.ts](../src/infrastructure/repositories/listingMapping.ts).

### Manual posting notes

The [manual posts panel](../src/features/listings/components/ManualPosts.tsx) distinguishes the owner’s record from provider state. A server action validates one of three manual sites and a boolean, then the repository conditionally advances the owned listing version. In that same transaction it adds a local publication row or clears only the matching local note. Competing changes roll back. A note uses the reserved `local-note-v1:` ID prefix, status `published` and the time it was marked. It carries no external ID, URL, provider identity, price override or last check. Import cannot supply this reserved namespace. Consumers must treat these rows as user reports only.

Only selected sites on drafts or active items accept new notes. Existing notes stay visible after deselection, sale or archival. Clearing a note leaves old imported rows and provider references intact. Removing the entire listing deletes its local notes. No marketplace calls or automatic status transitions follow.

### Inventory summary reads

The dashboard uses a separate [summary contract](../src/application/inventory.ts), not the full aggregate reader. Its [repository query](../src/infrastructure/repositories/drizzleListingRepository.ts) counts matches, clamps the requested page against that count, then selects at most 25 card summaries in a read-only repeatable-read transaction. Count and rows use the same session-derived owner and optional title, status and selected-destination predicates. The card reads the saved destinations from the parent row. The explicit manual notes filter instead checks for a qualifying child row with a correlated `EXISTS`, so multiple notes count once and deselection cannot hide reminders. The count query also computes local status totals and open asking value. A correlated lookup ordered by image position returns just the first stored photo ID per card. The existing owner-checked image route handles explicit photo display. Image records, publication collections, descriptions, full JSON attributes, credentials and private paths are not loaded. Category display preserves the existing eBay → OfferUp → Facebook → Craigslist → Reverb → `No Category` precedence. Full reads remain available for detail/edit/media/provider workflows.

The optional local status filter and title predicate apply to both the matching count and the page. A status change updates only the owned listing's status and version, conditional on the displayed version. Browser deletes check the displayed version after locking the owned row and before scheduling any cleanup. A stale editor may retrieve the latest owned listing for in-tab comparison. Applying choices has no server effect until an explicit version-checked save. Photo mutations remain separate.

Title matching uses parameterized PostgreSQL `ILIKE` with explicit `!` escaping, so `%`, `_`, `!` and backslashes retain their literal meaning. Case folding follows the database locale; this is not accent-insensitive, normalized Unicode or full-text search. Input and URL normalization, the 100-unit limit and page semantics are described in [inventory title search](../README.md#inventory-title-search). Search is an explicit GET submission, not a request per keystroke. Dashboard links disable speculative detail prefetch so search/paging do not hydrate another aggregate or request private-image/provider data. Deletion refreshes the current inventory URL and clamps an empty final page. Separate visits can observe concurrent changes; no cross-request snapshot is promised.

No index migration was justified for this slice. Existing `listings_owner_created_idx(owner_id, created_at, id)` supports owner-prefix reads; PostgreSQL can incrementally sort tied timestamps for the mixed descending/ascending order. A bounded local test with 10,000 synthetic rows (5,000 per owner) observed 25-row first-page plans using that index and incremental sort, with all measured count/page statements below 10 ms. Selective literal searches and deep pages also used scans/sorts in that fixture. These measurements are not a production guarantee: substring counts can scan matching-owner data and deep OFFSET pages still do more work. Revisit actual plans and workload before adding a mixed-order index or larger search/pagination infrastructure.

## Security boundaries

- **Identity:** GitHub OAuth is handled by Better Auth. Protected pages/actions validate the database-backed session and derive the internal user ID on the server. Cookie caching is disabled; session cookies are HttpOnly, SameSite=Lax and Secure for HTTPS origins. Configured-origin and CSRF checks remain enabled. See [auth options](../src/auth/options.ts) and [session boundary](../src/auth/session.ts).
- **Authorization:** Services take a trusted owner ID; repositories scope parent reads/writes to that owner. Image access also checks the matching child/reservation. Knowing a listing/image ID does not grant access. PostgreSQL RLS is **not** enabled: application authorization is the boundary, and direct database access is privileged.
- **Validation:** Server mutations parse untrusted input using Zod/domain rules. Browser-submitted ownership cannot assign an owner, and ordinary saves/imports cannot attach arbitrary Blob paths. Canonical validity is separate from marketplace readiness.
- **Credentials:** Auth, database, Blob and Reverb encryption configuration is server-only. Reverb PATs are encrypted with AES-256-GCM under a dedicated key, with owner/environment as authenticated context. The user necessarily enters the PAT in the connection form; subsequent status responses expose safe metadata, not plaintext or ciphertext. Neither PATs nor signed image URLs belong in browser storage or logs.
- **Provider boundary:** Reverb's client pins the configured environment host, validates responses/links, disables redirects and applies timeouts. Browser input cannot choose a provider host or delete URL. Errors returned to the UI omit raw provider responses, SQL and secrets.

These controls do not make the application public-launch ready. Multi-instance abuse controls, sanitized operational monitoring, rotation/backup procedures and deployment configuration need a separate operational pass. No teams, roles or admin UI are implemented.

## Private images: metadata is not a public URL

1. An authenticated owner requests an upload reservation. The server generates image identity/path and grants an exact-path, MIME/size-constrained, five-minute PUT capability with overwrite disabled.
2. The browser uploads bytes directly to PRIVATE Blob. Finalization reads the reservation in a short transaction, verifies the remote object and image header outside PostgreSQL, then rechecks and commits metadata in a second short transaction.
3. A browser image read goes through the owner-authorized application route, which redirects to a 60-second signed GET. The durable record stores a pathname, not that URL.
4. External-provider ingestion uses a separate owner/listing/image boundary. Before signing a 15-minute GET, it durably extends `providerRetainUntil` to at least expiry plus one minute. Repeated capabilities never shorten retention. Ordinary browser reads do not extend it.
5. Removing an image/listing removes it from the product immediately. Physical deletion may wait: trusted paths and deadlines survive in `image_cleanup`. The explicit operator cleanup command claims a due entry, commits, deletes remotely, then acknowledges in another short transaction. Referenced images/live reservations are protected; failures remain retryable.

The eBay private-photo preparation slice also uses this storage-lifecycle hold before reading bytes server-side: five minutes plus one minute of margin, never shortening a prior hold. It fully decodes a bounded static JPEG/PNG, then rechecks owner/listing/image and Sandbox connection versions. Only a temporary non-exporting summary reaches the browser; no signed source URL or token is needed. This is not Reverb-style URL ingestion. A separate isolated simulation journal exercises durable claims, pre-send fences and create-response evidence with generated fixture bytes and loopback fakes only. Database constraints label every record simulation-only; normal composition contains no uploader. Partial/unknown responses block reposting, including identical source/export content under a new local image ID; same-owner connection-row locking serializes the content check. Stale success remains a residual independent of local product deletion. No actual EPS association or original-byte fallback exists. Support clarifies that Sandbox create supplies URL/expiry and Location, while getImage is unavailable; a known ID alone is not recoverable. Actual URL formats, ingestion and real-transport review remain gates. See [private media scope and gates](ebay-private-media.md).

The [local derivative boundary](photo-derivatives.md) separately implements accepted privacy defaults. A server-only entry derives the session owner; its application service commits max source retention, then runs bounded classification, Q95/4:4:4 or adaptive lossless PNG encoding, final-container/full-decode verification and distinct source/export hashing outside transactions. It revalidates source/listing/connection before returning operation-local internal bytes. Two jobs/no queue and a 15-second eligibility deadline do not imply native preemption; cancelled native work retains capacity until settlement. No client DTO, route/action, provider consumer or schema was added, and existing image/browser/bundle/Reverb behavior is unchanged.

The separate [real media persistence foundation](ebay-real-media-persistence.md) implements schema and guarded repository transitions. Immutable source and derivative fences scope to verified seller/Sandbox across owners, IDs, connections and recipes. Receipts preserve partial/conflicting evidence; stale complete outcomes remain residual. The [internal fake-only workflow](ebay-fake-media-workflow.md) composes live-session/owned one-use review, accepted privacy derivatives, shared capacity and those transitions in isolated disposable databases. Actual OAuth profiles, route/runtime composition and real provider transport remain unchanged/disabled. Production receipt admission stays closed; owner RESTRICT and immutable retained evidence are not an account-offboarding policy.

Signed URLs are bearer capabilities until expiry, not permanent public access. Recipients can share them and downloaded bytes cannot be revoked. Reverb keeps its ingested copies; deleting local photos does not delete those copies. Signature/header checks are not full malware scanning or EXIF removal. No cross-system transaction or automatic cleanup scheduler is claimed. See the [image operations and setup guide](../README.md#private-media-boundary) for limits, failure handling and operator commands.

## Reverb: explicit actions, conservative recovery

Pure preview mappers and the network integration are different boundaries. Visiting the Reverb listing page reads local data only—no automatic shop, taxonomy or status request, polling or `useEffect` fetch. Private image reads may still contact Blob; “no passive Reverb traffic” does not mean “no image network traffic.”

- **Load/prepare:** Loading explicitly fetches real shop/categories/conditions. Preparation revalidates selections against fresh provider data and saves an expiring, version-bound review. Shipping uses a real selected profile or the canonical USD rate for US_CON.
- **Create:** Reconcile the deterministic listing-derived SKU with `state=all` first. A valid existing draft can be adopted. Otherwise, record an attempted-POST fence before transmitting `publish=false`. Private photo capabilities are server-generated and sent only in the provider payload, never the review response.
- **Refresh:** An exact known ID refreshes state; a sole draft can be adopted when there is no active identity. Multiple matches and ID mismatches stop for manual resolution. Non-drafts must be managed on Reverb. Unlinked legacy posting history is preserved without blocking active reconciliation.
- **Delete:** Require an explicit confirmation, then a fresh exact-SKU/ID/draft check before one DELETE. A post-delete lookup determines the outcome, including after 404/timeout/5xx. Never blindly repeat an uncertain DELETE. Local listing, photos and connection remain.
- **Recreate:** Confirmed absence of a previously confirmed resource records `missing`, clears active external identity and resets the confirmed create fence. A new deliberate review can create one replacement after another SKU check. An ambiguous POST that was **never confirmed** stays fenced even when lookup returns zero matches.

Short leases and owner/listing/connection/version checks guard commits against stale workers. All Reverb HTTP and Blob signing run outside database transactions. A provider success followed by a database failure needs reconciliation, not a blind retry; this is conservative duplicate prevention, not a distributed exactly-once guarantee. There is no remote content update, auto-sync, live-publish action or background worker.

See [Reverb draft integration](reverb-drafts.md) for protocol details, conflict policy and Sandbox procedures.

## Verification and next boundary

Unit/component tests cover domain, mappers and explicit UI actions. PostgreSQL integration tests exercise real constraints, ownership, concurrency, leases and failure recovery. Chromium workflows use isolated fake Reverb/image services and real test database sessions; CI needs no personal provider credentials. Real GitHub OAuth, PRIVATE Blob and Reverb Sandbox smoke tests complement—not replace—those automated checks. See [validation commands](../README.md#validation); exact run results belong in the relevant PR.

Browser localStorage is retained only for deliberate validated legacy import; it is not inventory persistence. Import never silently deletes old browser data or assigns another user's records. Pre-auth database ownership migration is a separate explicit operator workflow, documented in the [README](../README.md#existing-pre-auth-database-listings).

The [eBay Sandbox connection foundation](ebay-oauth.md) preserves these boundaries but uses authorization-code OAuth rather than a Reverb PAT. One-use state binds the active app session, owner, exact Sandbox RuName/configuration and connection version. AES-GCM tokens use independent envelopes and owner/environment/seller context. Refresh leases and conditional commits fence stale work; all provider HTTP stays outside transactions. Read-only authenticated GetUser replaces mocked Commerce Identity and was verified against two distinct Sandbox sellers. Exact trusted loopback HTTPS is separate from public application deployment.

[Read-only preparation](ebay-preparation.md) uses a separate base-scope application token for Taxonomy and ordinary used-condition metadata. Explicit owner-scoped actions validate the listing and connected seller before reads, then recheck listing/connection versions. The pure mapper returns an allowlisted review, never a remote-write capability. Page rendering and ordinary local saves make no provider calls; no metadata or photo URL is persisted by this slice.

[Seller readiness](ebay-seller-readiness.md), merged in PR #10, adds separate account/inventory read-only permissions bound to one-use owner/session/config/version state. Explicit checks inspect registration and program enrollment, distinguish available/not-enrolled/ineligible/unknown-failure policy groups and independently inspect locations. Complete nonempty pagination is validated; only the observed explicit empty first page may omit metadata. The real unenrolled/zero-location report, normal same-seller refresh and native browser storage/cookie privacy passed. Real enrolled-policy, nonempty/default-created-type and multi-page behavior remain deferred, distinct from synthetic tests. No report grants staging or publishing capability.

Reverb's SKU/fence behavior is not evidence of equivalent eBay publishing guarantees. EPS transfer, guarded inventory staging, offers/publishing, public launch, background synchronization and broader operational tooling remain future work. The eBay mapper remains pure and no such provider writes are added.
