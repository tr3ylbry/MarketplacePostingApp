# Unpublished offers for an existing item

V1 stays local. The eBay review shows a **saved history** message for the signed-in owner. Opening the page only reads local data. There is no create or verify action connected to eBay. The server workflow runs in tests with signed synthetic sessions, disposable PostgreSQL and a simulated provider.

## Why there is no item write

An Inventory Item PUT can replace the item at a SKU. Even an empty lookup leaves time for another client to write. This workflow has **no item create, update or delete operation**. It also has no offer replacement, cleanup, publication, token refresh, photo or retry operation. There is no way to make a missing item eligible by writing it.

The [existing-item service](../src/application/ebayExistingOfferWorkflow.ts) is separate from the older isolated browser simulation, which can insert new items into a test schema. The [dedicated seller observation](v1-readiness.md#ebay-acceptance-and-limits) did not authorize adoption of any item or an exception for HTTP 404. No previous attempt or identifier is imported.

## Managed-item policy

1. **Create an unpublished offer.** The server derives a minimal offer from an owned, saved draft with eBay selected. Require a live session and Sandbox connection, no refresh in progress, current configuration and the exact base, account-read and inventory scopes. No normal connection flow requests this combination. A trusted local source must independently link the owner, listing, seller, SKU and specific item revision. Neither the title nor a matching SKU proves that link.
2. **Verify the recorded offer.** After a clean HTTP 201 and local acknowledgement, a separate review can read only the saved ID. The user can sign back in as the same owner after process loss. The listing, item revision, seller, connection, configuration and grant must still match. Require the [exact unpublished response](ebay-disposable-offer-operator.md#verify-the-recorded-offer). A verified result describes one observation in time. No association, ownership or new write permission follows.

Before creation, require completed registration, no reported zero selling limit, Business Policies enrollment, exact title, SKU and [one-unit shipping](ebay-disposable-offer-operator.md#single-unit-shipping-check). Require a complete, unfiltered, explicitly empty offers result. The local contract rejects partial pages, missing totals, additional settings, ambiguous errors including 404/25713, unknown fields and duplicated keys. It deliberately accepts fewer responses than a general eBay client might.

The [provider contract](../src/application/ebayExistingOffer.ts) requires a single conditional creation against the same item revision, with no related offers, listings or groups at the moment of creation. The fake can enforce this. The project has **no evidence of an equivalent eBay guarantee**. An adapter may not translate the condition to a read followed by an unconditional POST. Do not enable a real sender or offer grants on this evidence.

## Single-seller V1 policy (offline)

The separate `singleSellerOfferWorkflow` permits an explicit selection in place of a managed link **only for an independently pinned owner and one Sandbox seller**. The server supplies that pair before inspection. A different connection cannot choose the pin. This policy is never a fallback from the managed workflow.

1. **Inspect** the pinned seller’s simulated inventory. The server suggests unused items that match the saved title exactly and pass the strict one-unit shipping check. A title can describe several items. Nothing is selected automatically, even if there is only one match. No previous test SKU or remote ID is imported.
2. **Select** one item by checking its displayed SKU against your inventory. **Confirm** exclusive use separately after reviewing the SKU, title, quantity, US fixed-price format and risk of a duplicate or leftover draft. The [offline panel](../src/features/ebay/SingleSellerReview.tsx) exercises these prompts in component tests only. The [server review](../src/application/ebaySingleSellerReview.ts) issues separate, short-lived, one-use tickets for these steps. It keeps at most 32 outstanding reviews per instance. A ticket cannot bypass the owner, session, listing or deadline checks. Neither the item body nor a caller-supplied SKU is accepted.
3. **Recheck** seller readiness, the full strictly validated item including any optional allocation and locale, the unfiltered empty offer collection and explicit absence of groups and listings. Unknown coverage stops. The fake supplies normalized relationship evidence. Missing fields in a real item response would not establish that evidence. Commit the creation intent and check current authorization under lock before one offer POST.
4. **Recover** only from a clean saved ID, using a new review and one exact unpublished read. The single-seller intent binds the planned item and offer to a distinct policy tag, owner, seller and listing. Its tag cannot be a managed revision. Neither policy can resume the other’s creation. The saved ID allows no inventory operation.

Exclusive use is a human undertaking. The last checks cannot prevent an external client from changing the item or creating a duplicate just before the POST. The simulated race test deliberately allows two remote drafts and verifies the workflow reports only a saved reference. Selection and matching fields establish neither ownership nor uniqueness.

## History and failure behavior

The [repository](../src/infrastructure/repositories/drizzleEbayExistingOffer.ts) uses the [existing Inventory history](ebay-inventory-persistence.md). A fresh initial-stage attempt fences only this offer creation. Its payload digest includes both planned records and either the independent revision or the single-seller policy binding. The separate empty-media marker distinguishes it from item writes. An existing item intent cannot be reused. Verification consumes its own inspect claim. The original managed policy needs no new retention rule.

Reviews are one-use and process-local, at most five minutes. Confirmations have a 30-second work budget and two shared slots held through settlement. Each step checks the exact owner and session. The final check takes listing, connection, seller, resource, attempt and session locks before sampling database wall time. The existing 60-second claim lease and earlier deadlines still win. Provider work stays outside transactions.

| Local evidence | Next action |
| --- | --- |
| No eligible selection or link, or missing context | Keep the preview. Never stage an item to satisfy this check. |
| Review cancelled, expired or stale | No automatic retry. A consumed claim may require private review. |
| Creation intent without a reliable acknowledgement | Treat the offer as possibly created. Do not search by similarity, recreate or infer absence. |
| One timely, saved 201 | Review the saved ID only. Cancellation after dispatch can leave an acknowledged ID without success being reported. |
| Late or contradictory evidence, interrupted verification, changed context or an ambiguous read | Preserve history for private review. Do not adopt a candidate or send another request automatically. |
| Matching verification | Display historical status only. Keep the existing seller hold and all consumed actions. |

The seller hold blocks ordinary Inventory and managed-item writes for other drafts. Only the prospective offer sequence below has a narrow exception. No override, purge, reconnection shortcut or automatic release was added. The UI never returns the seller, offer ID, proof, response body or credentials.

## Before live use

The single-seller decision covers offline work only. For a live single-seller run, verify the independently configured seller, an eligible existing SKU and a source of complete competition evidence. Resolve ambiguous empty results such as 404/25713 separately. Require explicit acceptance of the external race and possible leftover draft. The managed path still needs an independent item link and provider-side conditional creation. Both paths need a hold and recovery decision, exact grant, bounded transport, authenticated UI wiring and separate execution approval. Keep normal writes disabled.

Run the focused tests in the [isolated test environment](../README.md#validation).

```sh
npm test -- src/application/ebayExistingOffer.test.ts src/test/offerProbe.test.ts src/features/ebay/SingleSellerReview.test.tsx
npm run test:integration -- src/infrastructure/repositories/ebayExistingOffer.integration.test.ts
```

## Choosing an existing item

The fake provider returns one complete inventory snapshot for the pinned seller. The internal response has a 64 KiB limit and at most 50 records. Reject duplicate keys, SKU aliases that differ only in case, unexpected page fields, wrong sellers and inconsistent totals. This deliberately small test contract makes no assumption about real pagination. Empty or failed searches cannot switch to the older simulation that checks only the app-generated SKU.

The panel receives the title, expiry, one review ticket and only the matching SKUs with random choice IDs. It cannot supply an item, SKU or seller. Each selection consumes the entire list. The confirmation keeps the original deadline and requires the same signed session, draft version and seller history. Before creation the server reads that exact SKU again and compares the complete validated observation. A changed item stops the attempt. Recovery uses the saved SKU and offer ID even after a restart and never searches again.

[Migration 0017](../drizzle/0017_selected_inventory_sku.sql) keeps the original resource and action history. Only the single-seller offer sequence can bind an existing seller SKU. Accept 1–50 ASCII letters, digits, underscores or hyphens starting with a letter or digit. Preserve spelling and reserve the entire `mpa-ebay-` prefix for the exact app SKU derived for that draft. Under the seller lock, refuse case aliases and a second binding for the same draft. No data rewrite, new table or development migration is needed to run the disposable tests.

## Multiple items for one seller (offline)

Migration 0016 adds one optional, immutable count to the existing attempt history. Only a fresh single-seller offer claim and its saved-ID verification can use it. An absent count keeps the original rules, including for every historical attempt. The generic Inventory writer, managed workflow and cleanup receive no exception. No hold is cleared.

The count binds a review to the number of previously verified, distinct SKUs. Under the seller lock, require every other resource to have exactly one timely offer acknowledgement and one matching saved-ID verification, with current owner, listing, connection and grant bindings. A second client must obtain a new selection after this count changes. A competing draft can win the claim first. No provider request runs under those locks.

Any extra fact, interrupted claim, conflicting ID, missing link, stale prior draft or uncertain result blocks further creation for private review. A verified SKU cannot be reused. This conservative policy requires intact local history and cannot rule out an external seller edit after the last observation. It confers no real execution authority.

## What Inventory reads can establish

The [read-only assessment](../src/application/ebayOfferCompetition.ts) uses injected responses only. It has no network client. The server must supply an authenticated seller context and selected plan. Nothing in the ordinary application calls it. The target is the exact item followed by one SKU-only offers query, with no marketplace or format filters. Use one shared ten-second cancellation signal and the 64 KiB limit per JSON or XML response. No redirect, continuation, search by title, fallback or retry.

| Observation | Decision |
| --- | --- |
| Wrong item, changed title or shipping, missing read, unparseable result | Stop. |
| Either group reference array populated | Stop before the offers check. Omission on the strictly validated item means no membership reported at that instant. |
| Any matching offer, including an unpublished offer, another format or a different marketplace | Stop immediately. A published offer or a listing reference also signals listing activity. |
| HTTP 404 including 25713, inconsistent counts, missing data, pagination or filtering on an apparently empty result | Coverage unknown. Stop. The isolated test seller exception does not carry over. |
| Strict HTTP 200 with total zero, empty offers and no continuation | No Inventory offers reported for this SKU on this read. Independent listings remain unknown. No permission to create. |

The [Inventory v1.18.5 specification](https://developer.ebay.com/api-docs/master/sell/inventory/openapi/3/sell_inventory_v1_oas3.json) and [managing offers guide](https://developer.ebay.com/api-docs/sell/static/inventory/managing-offers.html) describe SKU-scoped retrieval. Always send the SKU despite the optional marker in the parameter table. The specification describes a generic 404 for this method. It does not establish that 25713 proves absence. [eBay's coverage note](https://developer.ebay.com/support/knowledge-base/5276) explains the visibility gap for listings created on the website or through Trading. A separate listing source or an expressly approved seller restriction is still necessary. An observation cannot reserve inventory against another client.

## Independent listing evidence (offline only)

Only after a strict empty Inventory result can the same seller context optionally supply one [seller-list page](../src/application/ebaySellerList.ts) within the original deadline. A matching item or variation SKU flags listing activity in that window. A case-only alias, missing identifier, incomplete page or refusal leaves listing status unknown. Even an internally consistent empty page or a page with no matching SKU cannot rule out a listing elsewhere or a change after the read. No branch grants creation permission.

The parser supports a narrow, unformatted XML subset with the expected namespace, success acknowledgement, counts and at most 50 rows. Unexpected fields, including an Errors element even with HTTP 200, stop assessment. It returns a fixed classification and retains no provider content. Generated examples exercise this logic without a live Trading request. No transport, additional permission, historical record change or production wiring is included.

## Separate local seller permission

The account checks need [account read access](https://developer.ebay.com/api-docs/master/sell/account/openapi/3/sell_account_v1_oas3.json). Inventory reads support read-only access. Creating an offer needs broader inventory management. The local opt-in requests exactly base identity, `sell.account.readonly` and `sell.inventory`. This combination permits more at eBay than the application enables. It does not grant any normal item, offer, photo, or publishing action in this build.

- Leave `EBAY_OFFER_CONNECTION_PIN` unset by default. Only an approved local launch may supply the server-only `offerConnectionPin` digest using independently verified owner, connection, seller and configuration evidence. Never derive approval from the current database row alone. Never use the disposable operator account as a substitute.
- Require the existing connected seller, explicit confirmation and an exact version under lock. Refuse competing consent, a lease, or retained Inventory history. Starting authorization advances the version. The old encrypted values remain until the same seller and exact grant are verified and saved. The normal token contract interprets omitted scope as unchanged from the request. Explicit differences fail.
- A successful authorization replaces the prior grant. No implicit renewal, switch back to readiness, reuse for image diagnostics, or ordinary credential access is provided. A different grant or renewed eligibility needs a separate review. No historical offer is adopted.
- Before a live attempt verify the effective notice, exact source, seller and exclusive-use decision. Obtain authorization for the particular connection and request limits. A real read or send still needs separately approved transport and coverage evidence.

## Read-only selection and competing offers

The internal `inspectSelectedCompetition` check takes a saved draft, an exact SKU and injected reads for one server-bound seller. It checks one inventory page (offset zero, limit 50), re-reads that SKU and checks offers without narrowing by format or marketplace. All reads share ten seconds. The server must authenticate and pin the seller separately. There is no live route or write permission.

The total must equal the row count. Reject case aliases, extra pages and mismatched selections. A fully counted singleton may carry an opaque, bounded page reference. Never follow it or use it as identity. Catalog and detail must independently match the same strict title, SKU and single-unit shipping rules. For example, only the detail may include the explicit fixed-price allocation. This comparison does not substitute for a write revision.

One matching offer blocks creation. A positive conflict does not prove ownership or permit adopting that offer. Only an explicitly empty page can advance to the optional listing search. Even a clear search leaves listings outside that window unresolved. A missing page, a 404 or a timeout cannot grant permission. The simulator's separate seller binding and exact digest checks remain unchanged.

## Exclusive seller with manual checks (offline only)

The [attested workflow](../src/application/ebayExistingOfferWorkflow.ts) is a separate simulation. It has no runtime caller, network adapter or automatic fallback. The managed policy still requires conditional creation. The earlier simulator still requires explicit absence of competing relationships.

1. The server pins the owner, seller and independently reconciled number of previously verified offers. An unknown history cannot supply a count. Do not default it to zero or derive it from the same lookup. A count is a consistency check and cannot detect a lost database by itself. Before another item, reconcile the prior reference and advance the expected count explicitly.
2. Select a matching existing SKU from a single complete page. The confirmation ticket binds that selection. Check two separate boxes for this item. Confirm that manual checks across listings, offers and groups found no conflict for this SKU. Confirm exclusive use and accept that another client could still cause a duplicate and a draft could remain.
3. Recheck registration and enrollment. Reread the catalog, selected item, unfiltered offers and one listing window within a shared ten seconds. Recheck authorization between reads. The parsed item must match the original digest in both reads, including optional fields. Require a counted empty offer collection and a complete supported window with no hit. Any 404 (including 25713), group, ambiguous result, warning or changed selection stops. A clear window and no reported group remain limited evidence. Neither changes the read-only assessment's permissions.
4. The separate policy digest binds the seller, owner, listing and expected count. Use the same permanent one-use intent, final locked authorization, saved-ID-only recovery and uncertainty holds as the earlier simulation. A different policy cannot reopen the attempt. No item mutation, publishing, cleanup, retry or credential renewal.

Only a generated provider is used in the tests. A competing external write after the last read can still leave two drafts. Actual seller access, independent history reconciliation, the listing search scope and any marketplace request need separate review before a live implementation.
