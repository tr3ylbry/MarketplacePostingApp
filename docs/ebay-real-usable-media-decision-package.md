# Real usable-media admission: contract decisions and next bounded slice

**Evidence update — 2026-12-06.** RA1–RA5 were approved for the disabled comparator in [PR #51](https://github.com/tr3ylbry/MarketplacePostingApp/pull/51), now merged. eBay’s [Managing images](https://developer.ebay.com/api-docs/sell/static/inventory/managing-image-media.html) and [Listing Management](https://developer.ebay.com/develop/guides/sell/listing-management) guides explicitly connect the create response’s `imageUrl` with Inventory `product.imageUrls`. This supersedes the earlier characterization below as only a cross-document interpretation. It does not establish preserved dimensions or decoded pixels, maximum-field eligibility, deployed Sandbox version parity or actual Inventory ingestion. Real admission, normal EPS transport and Inventory writes stay disabled.

**Decision update — 2026-12-06:** The owner approved [RA1–RA5 and one disabled comparator draft](ordinary-photo-acceptance.md#implemented-synthetic-slice). The earlier proposals below remain historical. This approval leaves real producer/admission, provider and Inventory operations, durable capability storage and development migration unauthorized.

**Historical checkpoint, 2026-12-04:** RA6 is merged in PR49 at `9be79179c19220377cc57df6b97d74751353c768`; actual merge-push Validate passed, including one Chromium workflow on its built-in retry. Migration 0015 was committed but not applied to development at this checkpoint. This is not evidence of present database state. See the [revision-specific journal check](ebay-image-verification-operator.md#database-journal-check). The [ordinary-photo benchmark and concrete RA1–RA5 package](ordinary-photo-acceptance.md) supersedes the earlier next-step recommendation below. RA1–RA5 were proposals at that point; see the December 6 decision above for the later, limited approval. The pre-RA6 gap table and uncommitted wording below are preserved historical observations, not unresolved defects attributed to the merged hardening.

**RA6-only authorization update — 2026-12-04:** The owner approved one still-disabled SQL-hardening draft PR, migration0015 if free, disposable testing and CI. The [RA6 implementation guide](ebay-normal-media-sql-hardening.md) records that delivery. Development migration, merge, real provider operations and RA1–RA5 remain unauthorized. The original proposal and its pre-implementation observations below are retained as dated history; their “uncommitted/no implementation” wording describes that earlier review.


Reviewed **2026-12-04, America/Phoenix**. **Local, uncommitted decision proposal only.** This is not approval to implement, publish, migrate, admit media or send a request. UM1–UM8 approved the merged fake assessment, not any new real consumer, identity exception or storage design below.

## Verdict

**NO-GO for real usable-media receipt/association admission or Inventory staging now.** There is useful affirmative documentation for primary `imageUrl` listing use, including Inventory, but not enough evidence to promote the successful maximum-field diagnostic into that contract. General-photo validation, current-version parity, the chosen identity level and durable-use expectations also remain open. Current SQL cannot safely become a real positive-admission boundary simply by widening its fixture expressions.

**Recommended next approval: one still-disabled normal-media SQL authorization/history hardening PR.** Its concrete scope and acceptance criteria are below. It can proceed independently of provider URL grammar because it changes only local enforcement, keeps synthetic-only receipt constraints and adds no real producer/consumer or network permission. No implementation is authorized by this document.

## Verified checkpoint and evidence boundaries

- Local and remote `tbryant/dev` are `3e372c85f903bf86104e1f1f98e6e31e09ef5bdf`. [PR #48](https://github.com/tr3ylbry/MarketplacePostingApp/pull/48) is merged, not draft: merge parents are `5d503314cff36f5438b7f410af88c14e60eb7909` and `49ad7939c1280540856a1a80462ac859b0c1d03a`; merge tree `ba73c7d192707492cbf76dffc426a2a5f5141294` equals the reviewed feature tree. [Actual post-merge Validate 47414506465](https://github.com/tr3ylbry/MarketplacePostingApp/actions/runs/47414506465) is a successful push run for this exact merge; its required steps passed. This is inspected historical CI, not a new test run.
- The [admission proposal](ebay-usable-media-admission-design.md) and [fake implementation guide](ebay-fake-usable-media-assessment.md) remain useful. Their preparation/draft wording is historical where contradicted by the verified merge. The existing private Stage 9B record still describes PR48 as draft/unmerged; that wording is superseded for this review, without editing the record.
- The existing private M3 report records one generated maximum-field fixture: POST201, GET200, 6,198-byte PNG, full decode/exact500×600 and all frozen visual checks passed; final settlement/acknowledgement completed. All **4/4** slots are exhausted. The result stays unknown/unassociated, with zero usable receipts/associations. Local fixture removal/private-object queueing and sign-out are historical; physical/remote erasure is unproven. No old URL, bytes, action, content, allowance or fence is reusable.
- [Real admission](../src/infrastructure/ebay/realMediaEvidence.ts) still throws; [normal runtime](../src/infrastructure/ebay/mediaRuntime.ts) returns disabled; the [Inventory planner](../src/application/ebayInventoryPlanner.ts) constructs no `imageUrls` and always has staging/media blockers. PR48's private proofs and process-local acknowledgements write no receipt or association. They are not external provenance or production SQL certification.

Only source, public documentation and already-sanitized project evidence were inspected. No private configuration, credentials, sessions, development data, database catalog or retained image/URL contents were inspected. Historical private reports/correspondence are not reproduced here.

## Source register: what was actually reviewed

All public sources below were reviewed on **2026-12-04**. API versions and release-table dates are source labels, not a claim about the currently deployed Sandbox implementation. Web-index crawl dates are not publication dates.

| Ref | Authoritative source and precise location | Version/date/provenance |
| --- | --- | --- |
| S1 | [Media OpenAPI JSON](https://developer.ebay.com/api-docs/master/commerce/media/openapi/3/commerce_media_v1_beta_oas3.json): `paths./image/create_image_from_file.post.responses.201`, `paths./image/{image_id}.get`, `components.schemas.ImageResponse` | Direct bounded public HTTPS read: 200, 112,208 bytes; OpenAPI3.0.0, `info.version=v1_beta.5.0`. SHA-256 `0ad949cd2fd6e1973506d5a6f4f673e3195d73844236f626e4fb031ec5e10f18`. No Last-Modified/ETag returned. |
| S2 | [Inventory OpenAPI JSON](https://developer.ebay.com/api-docs/master/sell/inventory/openapi/3/sell_inventory_v1_oas3.json): `paths./inventory_item/{sku}.put.requestBody`, `components.schemas.InventoryItem.properties.product`, `components.schemas.Product.properties.imageUrls` | Direct bounded public HTTPS read: 200, 831,100 bytes; OpenAPI3.0.0, `info.version=1.18.5`. SHA-256 `070e35efbc1e6b0c67c702d3bd9d8a4fb5046bcd948dca7170f1bc33d5a36a46`. No Last-Modified/ETag returned. Same legacy specification identity recorded in the Inventory lifecycle review. |
| S3 | [Media release notes](https://developer.ebay.com/api-docs/commerce/media/static/release-notes.html), v1_beta.4.2 and v1_beta.5.0 | Maximum field introduced 2026-03-26; v1_beta.5.0 dated 2026-05-05. The maximum-field addition describes access, not an Inventory-field mapping or preservation guarantee. |
| S4 | [Managing images, Selling Integration Guide](https://www.developer.ebay.com/api-docs/sell/static/inventory/managing-image-media.html), create/retrieve sections | No independent API version label. Describes create-body EPS URL/expiry, Location-based lookup and possible degradation of the stored picture. This is guidance, not a complete Sandbox encoding grammar. |
| S5 | [New Inventory release notes](https://www.developer.ebay.com/develop/api/inventory-api/release-notes) versus [legacy release notes](https://developer.ebay.com/api-docs/sell/inventory/static/release-notes.html) | New index reaches1.18.8 (2026-08-24); legacy index/S2 stop at1.18.5 (2026-05-14). New entries concern size-standardization, aspects and grading. This does not prove method/schema parity. |

Retrieval limitations: old method links redirected to broad API pages; one replacement Media method route was inaccessible through the web reader, and the inspected Inventory method page did not expose `imageUrls`. Those tool/page-rendering limits do not prove a provider outage or missing contract, and those pages are not substituted for method evidence. The public picture-policy retrieval did not expose a usable requirements body; no new numeric provider-limit claim is based on it. No API/image host was queried to compensate. Public documentation research is distinct from a provider acceptance test.

### Primary versus maximum: the affirmative contract and its limit

S1 gives `imageUrl` the listing-use role and explicitly connects the EPS URL returned by `getImage` to Inventory or Trading. Create and get reference the same `ImageResponse`; neither image URL property is required by that schema. S2 requires HTTPS image links and allows seller-hosted or EPS pictures, but names the older Trading upload path rather than either Media response property. Thus **primary EPS listing use is explicit; mapping a fresh create-body primary URL into `Product.imageUrls` is a supported cross-document interpretation, not demonstrated ingestion**. S4 also documents the create-body URL. Omitting a lookup for this one-shot consumer is the proposed least-request interpretation; a shared schema does not prove that create/get return identical targets or processing states. No getImage request is authorized or required to make this proposal pass.

`maxDimensionImageUrl` is explicitly the largest-dimension representation (S3). No inspected source explicitly designates that field for Inventory `product.imageUrls`, equates it with primary, or promises original dimensions. Generic acceptance of HTTPS/EPS links makes maximum eligibility plausible, not proven. The absence of an explicit statement is not a documented prohibition either. Do not turn a diagnostic pass into either conclusion.

## Proposed first real consumer and product behavior

**Intended consumer:** the server-side media-input step of a future explicit, one-shot Inventory Item staging action, specifically `product.imageUrls`. Proposed policy name: `inventory-item-product-images-v1` (not an existing API or approved runtime entry).

This would let an owner prepare the exact ordered photos for an Inventory Item request during one authorized operation. A future internal resolver could supply only that request assembler with the eligible primary URLs; the browser would receive temporary safe readiness results and logical photo references, not URLs. Ordinary Save, private previews, reload and background jobs would not upload, fetch, renew or resume anything. Loss of operation-local state means unavailable, not a saved reusable eBay-photo promise.

The media input is **not** an Inventory write grant. Seller/SKU ownership provenance, absent-then-upsert races, related offers/listings/groups and safe deletion remain independent NO-GO conditions in the [Inventory lifecycle](ebay-inventory-lifecycle-design.md), [persistence](ebay-inventory-persistence.md) and [planner](ebay-inventory-planner.md). A valid media operand cannot create an Inventory intent or solve those conditions. While those gates are closed, a future approved media implementation could at most report temporary preparation; it could not dispatch PUT/DELETE, create an Offer or publish.

Minimum consumer claims:

1. A native producer issued a private proof from its own fresh authenticated, bounded, unambiguous create response; the exact normal-operation parent and immutable send intent are known. A report, DTO, database row or caller `match` flag cannot issue it.
2. Exact owner/genuine live session, Sandbox seller, connection/grant/configuration versions, action/revision, owned listing/photo/order/source version, original source and submitted derivative identities/recipe remain bound. No diagnostic/capture-only parent is eligible.
3. The **same selected field** and named consumer were fixed before upload. Only its exact raw primary target can be used; no maximum-to-primary substitution, query rewriting, Location fetch, URL construction or fallback. Image validation and consumer eligibility are independent claims.
4. Full content validation under an explicitly approved policy completed for that representation and exact submitted derivative. Header dimensions or validation of a different co-returned representation is insufficient.
5. Current authorization, original review/operation/lease, provider-expiry headroom, cancellation, conflict/budget state and actual native/network settlement permit the positive decision after final blocking reads. The local admission acknowledgement is known, not inferred from HTTP success.
6. Any usable operand remains private and operation-local. Immutable facts do not make an association current; every use rechecks eligibility. No durable association may advertise recoverable/reusable media without its live capability.

These claims define the target decision, not an implemented real proof or an approval to obtain evidence.

## Identity: three different claims

| Identity | What can establish it | What it does not establish |
| --- | --- | --- |
| Local operation correlation | Exact local upload attempt, consumed action/session, immutable intent, revisions, source/derivative and selected-field/consumer bindings | A provider resource ID, remote ownership, remote deletion rights or delivery certainty |
| Provider API resource identity | Supported parsing of a fresh Location under an approved environment-specific contract, independent of image URL parsing | Ownership merely from possession, the identity of an Inventory Item/SKU, or an image-path ID |
| Image representation identity | The exact selected raw URL in that response plus independently validated returned content/provenance and policy | Equality with another URL/variant, durable availability or API resource identity |

S1 documents a Production Location template, `https://apim.ebay.com/commerce/media/v1_beta/image/{image_id}`, and an `image_id` string parameter. It supplies no identifier pattern/length/encoding constraints or complete Sandbox/relative-URI grammar. The earlier sanitized observation's Location origin differed from the upload origin; its normalized segment lengths cannot fill those gaps. There is no basis to equate that ID with an image-path segment. **No real Location parser is approved or derived here.**

Recommended explicit identity decision for the eventual one-shot URL consumer: permit only **authenticated-upload correlation**, label provider API identity unresolved, and grant no lookup/recovery/ownership/deletion assertion. S2's consumer takes image links, not a Media resource ID. This narrower identity level needs new owner approval; UM3 approved testing the distinction only. Alternatively, require a verified API resource ID and wait for an authoritative Sandbox grammar. That simplifies the meaning of “complete resource receipt” but blocks this consumer on facts it does not itself transmit.

The current synthetic complete receipt requires a fixed resource ID/Location and primary URL in SQL. A future correlation-only real contract would need a separate minimal non-capability representation and reviewed transition; it cannot pass nulls through, fabricate an ID or relax the synthetic contract incidentally. That later design is not part of the recommended hardening PR.

## Claim / evidence / blocker matrix

Legend: **D** documented; **O** historical observation; **C** current source; **P** proposed policy; **U** unresolved. Evidence levels must not be combined into a generic `usable:true`.

| Claim | Evidence and status | Decision / blocker |
| --- | --- | --- |
| PR48 is implemented | C + verified GitHub merge/actual push CI; stale private draft text is historical | GO to use the merged fake assessment as policy-test evidence only |
| Primary is the intended Inventory image input | D: S1 listing/Inventory bridge, S2 HTTPS/EPS input; cross-document mapping explained above | Recommend primary-only first contract; current-version parity and actual ingestion remain unverified |
| Maximum may replace primary | D: S3 access description; O: maximum M3 pass | NO-GO for that substitution; explicit consumer evidence and same-representation validation missing |
| Fresh create provenance | O: one guarded M3 create; C: capture/native producer discipline | Reusable pattern, not an admission proof for a normal parent; no historical promotion |
| API resource parser/ownership | D: S1 Production template/string; U: Sandbox raw grammar and ID variants | No extraction/ownership claim; choose narrower correlation level explicitly or keep identity blocked |
| General-photo validation | C: accepted local derivative validation; O: generated maximum PNG only | NO-GO for arbitrary photos or transferring maximum validation to primary |
| Exact target/egress safety | C: bounded opaque-URL, exact Sandbox origin, DNS/all-address and pinned anonymous TLS pipeline | Preserve unchanged. This proves neither consumer eligibility nor every valid URL variant |
| Useful lifetime/recovery | D: expiry field; C: original windows/headroom; U: consumer horizon, early invalidation/recovery | Operation-local only; no availability/renewal/erasure promise or implicit request |
| Current positive authorization | C: PR48 checks snapshots; legacy normal SQL gaps below | NO-GO for real positive commit until app and SQL enforcement are reviewed together |
| Immutable bounded acknowledgement | C: fake four-fact/2 KiB model and existing durable fences | Not a durable real-admission budget or cross-process proof; later real representation needed |
| Durable association/reuse | C: no real capability store; P: one-shot operand only | After settlement/restart the URL is unavailable. Durable encrypted reuse is separately gated |
| Inventory mutation/cleanup | C: current planner/persistence always refuse writes | Remains NO-GO regardless of media decisions; no ownership/race-policy change |

## General photographs, time and failure behavior

### Validation must remain a separate gate

The current [generated comparison policy](../src/application/imageComparison.ts) is frozen: exact500×600 RGB, ≤1 MiB encoded data, five-second native eligibility, exact marker/orientation bits with margin≥72, MAE≤8, RMSE≤16, worst-tile MAE≤22 and anchor delta≤10. [Header claims and full decoded geometry](../src/infrastructure/storage/diagnosticImageDecode.ts) are distinct. Geometry mismatch still refuses before response decoding; no resize/crop/rotate/pad/search or threshold change is proposed.

The earlier primary334×400 and successful maximum500×600 observations came from different fresh attempts. They prove neither a universal primary-size rule nor an equivalence between co-returned URLs. No bytes or URL may be recovered to compare them now.

The [accepted derivative policy](photo-export-privacy.md) and [implementation](photo-derivatives.md) validate the local submitted copy: preserved originals, admitted orientation/color metadata handling, stripped metadata, Q95/4:4:4 JPEG or lossless adaptive PNG, distinct final-byte identity, and bounded full decode. Their broader JPEG/PNG/alpha/profile fixtures are not evidence of how EPS preserves those features. Current local 10 MiB,4096-side/16,777,216-pixel limits are application limits, not confirmed Media limits; the downloader's narrower1 MiB profile must not be silently expanded.

Before arbitrary-photo admission, separately define a versioned policy for the **selected consumer representation**: supported static formats/depth/channel/color/alpha, independently oriented derivative reference, permitted provider transformations, quality/similarity meaning without generated markers, false-positive controls, corruption/truncation, resource/cancellation/settlement limits and privacy of returned metadata. Use generated non-sensitive portrait/landscape, rotated/mirrored, textured/color-chart and transparency controls plus unrelated/wrong-content negatives offline first. Decide whether anything beyond exact comparison is acceptable before seeking any real acceptance. The M3 recipe remains untouched even if a future photo policy differs.

### Operation-local lifetime is the approved direction

S1 distinguishes unused-image expiry from active-listing availability and documents expired-resource404. That is not a guarantee of availability until the timestamp, a universal lifetime, or erasure observed by this app. No duration is imported from video retention, examples or query strings.

Carry forward current original windows: at most30seconds for the operation-local response target, shortened by original review/operation/lease, genuine session/access/refresh validity, provider expiry minus60seconds and the existing policy cutoff. The current source cutoff is `2027-02-20T20:31:27.970Z`; this document does not extend it or approve a new consumer budget. SQL must sample wall time after its last wait; application monotonic/cancellation checks still apply. No clock or lease renewal follows a late result.

An eventual consumer needs an explicit remaining-time rule covering its complete authorized use/settlement; a URL that is fresh at receipt but expires before that use cannot be admitted. There is currently no approved Inventory-send horizon. Each invalidation, missing proof, lost process, expired/unsafe URL, conflicting fact or uncertain commit is NO-GO. A bounded identical local acknowledgement may be inspected/retried only under its existing rules; POST/GET/refresh/getImage is never a local-ack retry.

Complete URLs/queries remain server-only operation-local values, with no persistence, fingerprints, logs or browser exposure. No parameter semantics, raw reconstruction or guessed maximum variant is needed. Keep existing exact origin/port, raw-versus-parsed equality, public-address/peer/TLS, anonymity, redirect/retry refusal and resource limits. Access controls must bind the chosen field/consumer and current owner/session before each use. No database lock may span network, storage or native work.

Disconnect, changed grant/configuration/version, edit/reorder/deletion or offboarding denies live use and detaches current links; reconnect does not restore old eligibility. Preserve consumed actions, both content fences, bounded late/conflicting evidence and idempotent acknowledgement. If a response/commit is lost, do not reopen the send. Operation-local URL disposal is not guaranteed immediate memory erasure. Local deletion, expiry and queued cleanup never prove remote erasure. Accepted R1–R4 review/disposition obligations and original deadlines are unchanged; Inventory retention is not imported. Required identifying-history erasure needs minimum enforceable refusal or prior mutation disablement, never automatic fence release.

Durable encrypted storage, keys/AAD, authorized durable consumers, payload erasure/backup policy and recoverability are **separate unapproved decisions**. Without them a persistent receipt can only be historical evidence after the live handle is gone, not a recoverable usable-media association.

## Explicit legacy SQL enforcement gaps

These are source-confirmed gaps in closed/test paths, not newly reproduced exploits or flaws attributed to the M3 capture guard. No database regression was executed in this review.

| Gap and precise source | Failure scenario to test in the later PR | Required enforcement |
| --- | --- | --- |
| [Normal repository](../src/infrastructure/repositories/drizzleEbayRealMediaRepository.ts), lines83–109,118–141,157–194: early application `now`, context/session checks before later attempt/association waits | A lease/refresh/access/session expires during a later blocking read but an earlier timestamp/snapshot still participates in a positive decision | Current trusted database wall time after all relevant locks; final context checks at each positive transition, no historical timestamp bypass |
| Same repository, lines155–160; [association trigger0009](../drizzle/0009_ebay_real_media.sql), lines140–168 | Omitted acknowledgement options allow the fake association path; SQL checks refresh/receipt expiry but does not independently require the initiating live session or access expiry | Mandatory positive guard, correct session-owner hash/current access+refresh and grant/version checks in app and SQL; response-only acknowledgement cannot associate |
| [Attempt trigger0009](../drizzle/0009_ebay_real_media.sql), lines102–124; action index line85 | An unfenced normal row can be deleted, or its originally consumed binding altered, despite repository reclamation retaining rows | Every consumed action/binding is permanently retained in SQL, before and after intent; fresh reclamation retires the old row and inserts a new one atomically |
| [Normal review type](../src/application/ebayRealMedia.ts), line36; [fake orchestration](../src/application/ebayMediaWorkflowService.ts), lines57–62,75–82,99–106 | Original review/confirmation deadlines are process-local; acknowledgement clears `lease_until`, so a later association guard cannot recover the original complete authorization ceiling from it | A minimal immutable normal-operation authorization deadline for new claims if enforcing that ceiling durably; never guess/backfill a new deadline for history |

The [capture-only guard0011](../drizzle/0011_sandbox_image_capture.sql), lines52–112, already uses post-lock `clock_timestamp()`, current session/access/refresh checks and retained consumed capture actions. Verification adds its own immutable field/parent rules. Those protections must remain unchanged; they do not automatically cover normal admission. PR48 deliberately certifies neither the legacy SQL paths nor durable positive authorization.

## Decisions ready for owner review

| Decision | Recommended choice | Meaningful alternative / tradeoff | Status |
| --- | --- | --- | --- |
| RA1: first consumer | One-shot server-only Inventory `product.imageUrls` preparation, safe temporary UI results, no PUT | A Trading consumer has a documented EPS path too but introduces an unrelated product/API path; a durable saved association requires C | New consumer approval needed; existing Inventory NO-GO unchanged |
| RA2: selected field | Primary `imageUrl`, fixed before create; no fallback | Maximum requires specific consumer evidence; calling every EPS URL equivalent is unsupported | Primary has documentary support, not real acceptance; maximum eligibility unresolved |
| RA3: identity level | Explicit authenticated-upload correlation, API identity unresolved, no ownership/recovery/deletion claim | Require independently verified API resource identity and wait for Sandbox Location grammar | New narrower real identity policy and later receipt representation required; UM3 is not that approval |
| RA4: URL/lifetime | Keep operation-local B; no resume/retry, no useful association after handle loss; preserve original bounds | Encrypted durable C permits later reuse but adds unapproved keys, expiry, erasure and recovery work | B direction carried forward; named real-use horizon still needs approval/evidence |
| RA5: photographs | Keep M3 frozen; block arbitrary photos pending separately reviewed validation policy | Source-only decode or maximum-only match is cheaper but does not verify the consumer's image | Evidence/policy gate, not a threshold to waive in this proposal |
| RA6: next implementation | One still-disabled normal-media SQL authorization/history hardening PR as scoped below | Wait for every provider contract first; simpler sequencing but leaves independently understood enforcement gaps untouched | Recommended next authorization; no code/DB/publication authorized now |

RA1–RA5 need not be accepted to authorize RA6. None of these decisions can turn historical diagnostic records, raw proof flags or a successful synthetic result into real ownership/admission.

## Smallest separately authorizable implementation PR

**Proposed title:** Harden closed normal-media authorization and consumed history. One focused draft PR against then-verified `tbryant/dev`, kept unmerged for independent review.

### Exact proposed scope and prerequisites

1. Reconcile the current source and all existing work first. There are15 committed migrations0000–0014 at this review; use a new migration0015 only if still the next available slot. Never edit applied0009/0011/0012/0014 or run a development migration.
2. Tighten the existing normal attempt/association transition guards and internal repository: mandatory guard for a positive claim/fence/send check/association; authenticated caller supplied by trusted composition, session-owner/hash, exact media grant and current connection/source/content/version/revision checks. SQL is defense in depth over rows/bindings, not independent proof of an HTTP login or image pixels. Real admission remains throwing and the synthetic database/URL contract remains exact.
3. Preserve the lock order: owned listing → connection → image → live session → attempt → association (and relevant evidence before the final authorization). Read `clock_timestamp()` after the last possible wait, authorize at the transition, and SQL-own transition dates. Review implicit unique-index/foreign-key waits as well as explicit row locks; a check before a later wait is insufficient. A direct-SQL guard reached in reverse order should fail closed with bounded NOWAIT checks rather than wait in a reverse order. No network/native/storage work under locks. Do not merely move an application clock ahead of another lock. If closing those waits requires a broader coordination/schema redesign than this bounded scope, return that concrete blocker for separate review rather than claim coverage or expand silently.
4. **Minimum additional representation proposed:** one immutable `authorization_until` on new normal attempts, the effective minimum of the original internal review expiry, original30-second confirmation deadline, lease and session/access/refresh ceilings. Trusted composition passes the original ceilings, never browser timestamps; SQL bounds/stamps the new claim with actual wall time and never renews it. Preserve application monotonic checks. Capture-only and retained rows may remain null; null cannot authorize a new normal positive transition. No post-dated backfill, history conversion, automatic cleanup or silent reactivation. This one-field decision closes the ambiguity caused by clearing leases; it is not a new ledger or URL storage design.
5. Preserve normal owner/action/session/context bindings from insertion and prohibit deletion of consumed normal rows, including unfenced/retired rows. Keep exact retire+new-ID/token reclamation and unconditional consumed-action uniqueness, revisions and both content fences. Do not overwrite old actions or copy Inventory content rules into media.
6. Separate positive projection from evidence-only acknowledgement. Late, cancelled, revoked, conflicting or deadline-expired facts may remain append-only and idempotent under existing bounded rules but cannot newly associate, restore eligibility or release a fence. Existing rows missing the new deadline remain historical/unusable; no timestamp is reconstructed to bless them. Guarded current reads may detach stale links while preserving evidence.
7. Update only necessary internal fake adapters/types, schema metadata for that deadline, focused documentation and regressions. No new fake assessment framework, real contract/issuer/URL parser, consumer resolver, ledger, provider adapter, route/UI/job/key/dependency/OAuth change or enabling flag. Do not persist the fake four-fact model as a new real receipt contract. Normal transport, real admission and Inventory permissions remain false.

This scope requires explicit owner approval before implementation, disposable-database execution and PR publication. Applying its eventual migration to development, merging and any real acceptance would require their own authorization. A later real positive-admission design must still bind native producer/validation/consumer proof and the bounded non-capability receipt contract together; this PR would not certify that unfinished design.

### Meaningful acceptance criteria for that future PR

- Signed synthetic Better Auth sessions in uniquely disposable databases; generated photos and blocked external networking/SDK construction/private configuration. No live provider or development data. New legitimate normal controls must include actual current media authorization rather than preserving an unguarded shortcut in old fixtures.
- Demonstrated database lock waits crossing lease, session, access, refresh, review/effective-authorization deadlines at claim, intent and positive acknowledgement, including waits after initial context validation, at the final association/evidence read and under unique source/derivative/action or foreign-key contention where applicable. Exact-boundary and valid-wait controls; old transaction-start time, backdated/future supplied update dates, absent guards and null historical deadlines cannot authorize a transition.
- Rejected positive transitions roll back their intended changes: no unauthorized intent/content change or association. Evidence-only late acknowledgements remain separately recordable without becoming positive. Direct SQL cannot bypass the same expiry/session/binding requirements; fail-closed lock contention is acceptable and does not start work.
- Direct UPDATE/DELETE/TRUNCATE cannot free any consumed normal action or change immutable pre-intent bindings. Reproduce A/photo1 → lease expiry → B/reclaim → A/photo2 refusal; successive/concurrent reclamations, stale tokens/revisions, insertion rollback and late evidence on old attempts preserve all history/fences.
- Duplicate/concurrent/lost acknowledgements are idempotent; conflicting evidence removes eligibility without last-write-wins. No acknowledgement grants a new external use. Preserve owner isolation/generic foreign conflicts, disconnect/reconnect invalidation, product/connection detachment and owner RESTRICT.
- Fresh migrations plus a populated pre0015 upgrade and safe repeat preserve old rows/receipts/capture profiles/fences; historical deadlines are not manufactured. Synthetic positive controls remain disposable-only, and real-looking URLs/contracts, capture-only admission, forged/copied proofs and normal runtime/Inventory enablement still refuse.
- Focused tests followed by an actual successful full repository check and exact-head CI, with all failed runs recorded, then independent review. These tests are proposed, not executed or credited by this document.

## Remaining evidence path and stopping point

After hardening review, decide RA1–RA4 explicitly. For primary-field/version parity, prefer targeted official documentation/OpenAPI reconciliation, not an automatic upload or a broad support exchange. For an API identity requirement, obtain the exact environment-specific grammar and handling of raw encoding/relative forms from an authoritative source; if unavailable, retain the blocker or approve the narrower correlation-only claim explicitly. For maximum substitution, require a source that actually maps that representation to the intended consumer; general EPS acceptance is not a substitute for the missing statement.

Any general-photo comparison policy must be frozen and independently reviewed offline first. If real ingestion or selected-representation validation remains empirically necessary, prepare a **new** exact-commit, distinct-content, one-use acceptance proposal and request ceiling only after implementation/security review. This document proposes no request budget and authorizes no experiment, getImage, refresh, HEAD, support message or alternate path.

Durable encrypted reuse remains a separate consumer/privacy/key/erasure decision. Do not expand B into a durable store or allow a saved link to imply restart recovery. Inventory ownership/external-client race/cleanup policy stays separate throughout.

## Validation and handling

This delivery adds only this local document; no source/schema/dependency change, branch switch, commit, push, merge, Notion update or other export. Local documentation validation exited0: all18 relative links (17 distinct targets) resolve; headings are unambiguous; trailing whitespace, final newline, privacy scan and one-file scope/preservation checks pass. The eight distinct external reference URLs were inspected through the public-documentation or GitHub reads above, not probed as provider endpoints. Their documented redirects/coverage limits remain explicit; HTTP200 alone is not contract validation.

The initial validation wrapper exited1 because it incorrectly expected `git diff --no-index --check /dev/null <new-file>` to return0. Git returned1 for the new-file difference with no whitespace diagnostics. The corrected wrapper distinguishes that expected diff status from validation failures; no whitespace/content defect was found or concealed. No runtime suite, CI dispatch, database access/migration, provider/image-host/DNS/Blob/OAuth operation, credential/trust change, fixture or cleanup ran. Only official public documentation reads and read-only GitHub/Notion evidence retrieval were used. Existing safety history, artifacts, workspace/configuration/ciphertext and original deadlines remain untouched.

Estimated progress stays **Stage 9B80/100; overall72/100**. A decision proposal establishes no additional acceptance milestone.
