# Read-only eBay Sandbox preparation

This first Stage 9B slice prepares a review from an owned canonical listing. It does **not** upload photos, create inventory items/offers, publish, update or delete any eBay resource. The metadata slice itself adds no tables or seller OAuth permissions. The separate [seller-readiness slice](ebay-seller-readiness.md) adds an opt-in read-only profile and one OAuth-state migration. Stage 9B remains in progress.

## Unpublished offer preview without a connection

Open a saved local draft, choose **Prepare eBay review**, then expand **View item and offer details**. No photos, metadata request or seller connection are needed. The page uses your current saved title. After editing, save and return to see the new title under the same SKU. Other users cannot review your item. A non-draft, a local eBay record (including ambiguous imports) or a title outside 1–80 characters blocks this new-offer preview.

The [local plan](../src/application/ebayUnpublishedOffer.ts) separates the proposed item from the offer. It creates no remote ID, local publication row or write authorization. It never reads image bytes. The [full Inventory planner](ebay-inventory-planner.md) still enforces its original media checks. This preview cannot satisfy or bypass those checks. The metadata review below remains an independent way to check a more complete listing.

The [existing-item offer workflow](ebay-existing-item-offers.md) adds local history and tests the server-side creation and recovery rules with a conditional fake. The ordinary app has no marketplace sender for this workflow.

### Creation versus publication

Public documentation reviewed December 21, 2026. These are documented requirements and project choices. The [subsequent dedicated test](v1-readiness.md#ebay-acceptance-and-limits) verified one unpublished offer.

| Step | Documented minimum | This preview |
| --- | --- | --- |
| First inventory item | The [Inventory OpenAPI](https://developer.ebay.com/api-docs/master/sell/inventory/openapi/3/sell_inventory_v1_oas3.json) describes SKU as the only required initial business value. The SKU goes in the path and the operation requires a JSON body. | Stable listing-derived SKU, title and quantity one. No catalog identifiers or photo links. Never use this partial item for replacement. |
| Initial unpublished offer | The same specification's `createOffer` requires an existing item's `sku`, `marketplaceId` and `format`. Success returns HTTP 201 and an `offerId`. | Same SKU, `EBAY_US`, `FIXED_PRICE`. Explicitly exclude catalog details because `includeCatalogProductDetails` defaults to true. This is an application choice, not a fourth required field. |
| Publication | [Publishing requirements](https://developer.ebay.com/api-docs/sell/static/inventory/publishing-offers.html) include an image, condition, product details, quantity, category, price, location and applicable policies. [Publishing is separate](https://developer.ebay.com/api-docs/sell/static/inventory/managing-offers.html). | Out of scope. No publish action, photo attachment, or provider client for this preview. |

A future write would require a seller-authorized Inventory grant (`sell.inventory`), JSON content type and content language (`en-US` here). Seller enrollment and account eligibility are separate prerequisites. The [overview of item and offer creation](https://developer.ebay.com/api-docs/sell/static/inventory/inventory-item-to-offer.html) describes fuller requirements, including business policies at creation, while the method text allows deferral. The public specification identifies 1.18.5 and the [release notes](https://developer.ebay.com/develop/api/inventory-api/release-notes) reach 1.18.8. Verify actual seller eligibility and deployed behavior separately. Do not assume an empty body, unenrolled account or particular category will work.

### Boundary before real staging

[Item creation replaces an existing SKU](https://developer.ebay.com/api-docs/sell/static/inventory/managing-inventory-items.html), potentially changing an active listing. No atomic create-only condition is documented in the inspected method. A prior empty read cannot prevent another client from creating the SKU in between. Likewise deleting an offer can end an active listing. Keep the [ownership and race restrictions](ebay-inventory-lifecycle-design.md), no automatic retries and no automatic cleanup. A local SKU is never proof of ownership.

The [synthetic comparison](../src/test/ebay/unpublishedOfferObservation.ts) applies the same [closed response rules](ebay-disposable-offer-operator.md#verify-the-recorded-offer) as the separate test operator. It uses synthetic IDs. Recovery requires the same acknowledged ID, SKU, marketplace, format and explicit unpublished status. A lost response, mismatch, unexpected listing or ambiguous data requires review. The disposable database tests preserve a known reference under an existing item hold. They simulate observations only. The item fence does **not** authorize an offer POST. Before any real two-step operation, separately protect each write with its own one-use intent, current owner/session/seller/version checks, dispute handling and recovery. A lost creation result cannot be resolved by adopting a similar offer.

For the next decision, require a documented way to prevent replacement or review a distinct risk policy limited to a disposable seller account with no valuable inventory or competing clients. No exception is enabled. Any separate approval must specify residual resources, the request budget and the stop conditions. Do not use the connected seller by default.

## Exercise an unpublished offer locally

The ordinary build keeps the preview above. Only the isolated Playwright build substitutes a simulator. Use the [test setup](../README.md#validation) with Node 24 and a disposable loopback PostgreSQL database ending in `_test`. Use an isolated checkout with no private configuration. The test account must be able to create and drop disposable databases. No seller login, image, developer key or marketplace access is required.

```sh
npm run test:integration -- src/test/ebay/offers/workflow.integration.test.ts
npm run test:e2e -- e2e/ebay.spec.ts -g 'simulate unpublished' --headed
```

The browser test signs in a temporary owner, intercepts the external authorization navigation locally, and registers three generated drafts directly in the disposable test schema. Other drafts cannot access these controls, even in a test build. Each starts on **Prepare eBay review**. In **Unpublished offer simulation**, select a scenario and choose **Create simulated offer**.

| Scenario | What the simulator records | What to do next |
| --- | --- | --- |
| Normal creation | An item, the ID returned by creation and a matching unpublished observation | Choose **Remove simulated offer and item**. The draft and test history remain. |
| Interrupted verification | The offer ID survived, but verification did not complete | Reload and choose **Verify saved offer**. Only a read of that exact test record is allowed. |
| Lost creation response | An offer exists in the provider simulator, with no ID acknowledged to the local workflow | Choose **Inspect test records**. Matching the SKU alone cannot resolve ownership. No retry, adoption or removal is available. |

When an outcome requires review, **Inspect test records** compares the creation history with the current simulated item and offer in one database snapshot. It reports only bounded categories. A matching candidate without a recorded ID stays unproven. Later changes, including an empty result or an apparent match after a conflict, never release the hold. Reloading clears the displayed inspection. The simulator permits one offer per seller and SKU. This does not model a real paginated offer collection or establish that other listings are absent.

The [test setup](../scripts/prepare-offer-simulation.ts) installs a separate `offer_test` schema only in disposable databases. It contains synthetic records, including the generated draft title. Discard that test database when done. There is no production migration. The simulator models no actual seller grant, listing fees, validation by eBay or publishing. No normal item, media or publication ledger authorizes or records these actions.

[Each form](../src/test/ebay/offers/workflow.ts) has a five-minute review window. The server checks the signed-in owner, session, fake connection and scopes, seller, listing version and plan under locks. Creation, verification and removal are separate steps. Each write intent commits before its simulated effect. Duplicate actions cannot repeat the writes. A changed binding, missing history behind a claim or interrupted intent blocks progress. A fresh form cannot release the claim. A verification conflict preserves the known ID in history.

The [simulator](../src/test/ebay/offers/provider.ts) refuses replacement and can atomically check and remove both matching records under lock. It requires the exact attempt, seller, SKU, offer ID, both payloads and unpublished status. The simulator shares a transaction with the outcome record. A real HTTP service cannot share that transaction. The lost-response scenario deliberately withholds the ID. Production still requires independent write protection, reconciliation of uncertain outcomes, explicit account authorization and a decision on concurrent external edits. Never infer a real cleanup permission from the test result.

## Explicit provider reads

Open `/listings/[id]/ebay` from a saved listing. Rendering reads the local listing and safe connection status only. There are no provider effects, polling or requests on ordinary local Save.

1. **Load eBay categories** requests the current `EBAY_US` category tree.
2. Browse its immediate branches and select an authoritative leaf category.
3. The server retrieves that leaf's item-aspect requirements and condition policy.
4. Choose a supported used condition and enter truthful required aspects. Brand/model may be prefilled from the owned listing; no identifier, exemption or provider ID is invented.
5. **Prepare eBay review** fetches requirements again and returns a validated review. It is always marked **not ready for remote staging**.

The server derives the owner from the authenticated session and requires an owned listing plus a locally verified, unexpired Sandbox seller connection before metadata access. It rechecks listing and connection versions afterward; an edit, reconnect or disconnect invalidates an in-flight result. No provider request runs inside a PostgreSQL transaction. Reviews/selections are transient UI state, not stored in browser Web Storage or PostgreSQL.

## Metadata and credential boundary

`EbayMetadataClient` pins `api.sandbox.ebay.com`, numeric category paths and `EBAY_US`. Redirects are forbidden; requests have 15-second timeouts, JSON validation and bounded decoded response sizes (64 KiB for tokens/default-tree references, 8 MiB for tree/aspect/condition metadata). Explicit gzip negotiation reduces transfer size; Node fetch decompresses the body before the byte cap is enforced. It checks tree/version, leaf and condition-policy identity before mapping allowlisted fields. Provider bodies, headers and credentials are never echoed in errors.

The official API has no root-only or paginated tree operation. The first root load retrieves the complete tree, checks at most 50,000 category nodes, depth 12 and 2,000 children per node, then discards descendants. Only one bounded root projection is cached in server memory. Every explicit browse checks the current tree ID/version; a change invalidates the projection. Concurrent full-tree loads share one flight, including serialization across different versions, so they do not multiply peak tree memory. Callers receive independent copies. Failed/partial trees are never cached. Branches/leaves still use official lazy subtree reads; there is no Redis, database cache or background refresh.

The byte cap bounds transient body buffers/JSON input; node/depth limits bound category traversal and the cache retains no recursive payload. They are not a general process-RSS quota. A future tree exceeding a budget fails safely and needs a deliberate compatibility review; the application never silently falls back to Production or removes the limits.

Taxonomy and ordinary used-condition metadata use a separate **application access token** requested through `client_credentials` with only `https://api.ebay.com/oauth/api_scope`. The token is cached in server memory with expiry skew and concurrent-request deduplication. It is not persisted or returned to the browser. Seller authorization-code tokens and refresh behavior remain unchanged. CI uses synthetic API-shaped fixtures and the real parser against an isolated fake; the separate real read-only evidence is recorded below.

## Pure mapping

The mapper accepts the canonical listing, a selection and fresh validated metadata. It produces a review containing a deterministic `mpa-ebay-` SKU based on immutable listing identity, the leaf/tree version, title, description, used-condition enum, validated aspects, positive USD decimal price and quantity one. Acquisition cost, contact data, other marketplace preferences, credentials and private image paths/URLs are excluded. Local photo counts are informational; bytes are not exported.

Titles over 80 characters, descriptions over 4000 characters and prices with more than two decimal places fail rather than being silently truncated or rounded. Selected aspects must exist in metadata and satisfy required fields, cardinality, length and selection membership. Duplicate/reserved names fail closed. This slice supports ordinary string aspects and a conservative used-condition allowlist. Number/date/range formats, conditional choices, refurbished permissions and condition descriptors remain unsupported; required unsupported fields block review.

The review is an allowlisted DTO, **not** an Inventory API request body or authorization to write remotely. It creates no `MarketplaceListing`, attempt, media or inventory record.

## Real Sandbox metadata verification — 2026-11-08

Two bounded sequences made **14 requests total**: two base-scope application-token exchanges and 12 metadata GETs (two default references, two full trees, four subtrees, two aspect reads and two condition-policy reads). The first measured the existing implementation; one final sequence checked the focused correction. All returned HTTP 200. There were no retries, seller consent/token operations or resource writes. No authenticated response or credential was saved to a file.

Final-sequence measurements:

| Operation | Decoded bytes | Request/body time |
| --- | ---: | ---: |
| Default tree reference | 50 | 1,055 ms |
| Complete tree | 4,460,684 | 1,114 ms |
| Music subtree | 108,208 | 605 ms |
| Selected pedal leaf | 339 | 292 ms |
| Leaf aspects | 21,221 | 556 ms |
| Leaf condition policy | 354 | 418 ms |

Tree version **134** contained **17,105 nodes**, depth **6**, and **34 root branches**. Full-tree JSON parsing took 14–15 ms across the two runs. Gzip was observed, but the full-tree response omitted Content-Length: its compressed transfer byte count was not measured. Header-reported compressed sizes were 6,020 bytes for the music subtree and 4,275 bytes for aspects; these differ from decoded body sizes. The diagnostic process used about 143–144 MiB RSS at the root measurement, including imports and in-memory evidence; this is not a Next.js load benchmark or an asserted application memory ceiling.

The 8 MiB decoded cap **did not fail** for this Sandbox tree. The confirmed inefficiency was repeatedly downloading the same full tree on root reload; bounded version-aware projection caching removes that repeat work. No parser schema relaxation was necessary. The actual pedal leaf had ten aspects, two required (Brand/Type), and four conditions, two within the used-condition allowlist. Observed omitted optional length/usage properties parsed correctly. The pure mapper produced a non-staging review from a synthetic listing and these actual requirements.

The real parser and cache were exercised against the exact responses retained only in diagnostic memory; repeated parser/cache checks made no further HTTP calls. This is provider-response compatibility evidence, not real browser seller/metadata interaction or remote staging. Existing browser/owner-isolation coverage remains fake-provider testing. No Production metadata was substituted. Large future trees, unsupported required formats and restricted refurbished conditions remain explicit limitations.

## Remaining Stage 9B work

- [Seller location/policy readiness](ebay-seller-readiness.md) is merged in PR #10 with bounded real unenrolled/empty-location and browser-privacy acceptance. Real enrolled policy/nonempty pagination coverage remains deferred.
- [Private-photo preparation](ebay-private-media.md) adds explicit owner-authorized private byte validation and source retention. EPS upload/readback, durable associations/uncertainty and residual-copy handling remain gated; no real transfer is enabled. Reverb's signed-URL ingestion is not assumed to be an EPS contract.
- Explicit Sandbox inventory staging with conservative SKU reconciliation, concurrency fencing and minimum safe cleanup. Inventory PUT replacement can affect associated offers; write safety must be reviewed first.
- Focused fake-provider coverage, followed by a separately approved real Sandbox plan specifying exact test resources and cleanup.

See the [separate future EPS and Inventory plans](ebay-next-slices.md) for ownership, uncertainty, cleanup and acceptance gates. No real inventory, offer, EPS/media, policy, location or listing mutation is authorized by this slice. There is no background sync, live seller support or public application deployment.

Official contracts: [Taxonomy](https://developer.ebay.com/api-docs/commerce/taxonomy/overview.html), [Metadata](https://developer.ebay.com/api-docs/sell/metadata/overview.html), [application-token grant](https://developer.ebay.com/api-docs/static/oauth-client-credentials-grant.html), [condition IDs and Inventory enums](https://www.developer.ebay.com/api-docs/sell/static/metadata/condition-id-values.html).
