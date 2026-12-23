# Disposable US unpublished offer diagnostic

**Disabled by default. Separate approval required.** The [preview and simulator](ebay-preparation.md) remain separate. This is a standalone manual process outside Next, server actions, jobs and normal OAuth. Its only permitted target is a fresh, empty US test seller under a separately approved procedure. The [completed observation](v1-readiness.md#ebay-acceptance-and-limits) used separate checks. Its seller is no longer empty. Do not launch for local development. Never use the usual database or the simulator's account, schema or records.

## Decision before execution

[Inventory OpenAPI](https://developer.ebay.com/api-docs/master/sell/inventory/openapi/3/sell_inventory_v1_oas3.json) permits sparse initial item and offer payloads. [Publishing](https://developer.ebay.com/api-docs/sell/static/inventory/publishing-offers.html) requires more data. [Business policy enrollment](https://developer.ebay.com/api-docs/sell/inventory/overview.html) remains a seller prerequisite. A sparse request can still fail in the actual environment. No claim is made about support for an unenrolled seller.

The item PUT can **replace** an existing SKU and change a live listing. Neither an empty read nor a unique new SKU eliminates a concurrent external edit. The [normal ownership decision](ebay-inventory-lifecycle-design.md) remains NO-GO. Require explicit acceptance of this residual risk solely on a dedicated, disposable test seller with no existing inventory, offers, listings, unrelated clients or activity. Never use an account with anything of value. Do not interact with it in parallel. There is no automated deletion. The account may retain an item and an offer after success or interruption.

## Execution boundary

The [entry](../scripts/unpublished-offer.ts) requires a separately reviewed, time-limited, private activation. There is no enabled package in Git. Before approval, verify the exact source, build, locked dependencies, application registration, callback, notice coverage and a trusted, exclusive loopback HTTPS origin. Use a fresh browser profile. The operator does not install packages, change trust or register a user with eBay. Its GitHub owner authentication uses the existing Better Auth settings against a separate database. It compares the signed session's GitHub account ID to a preselected private digest. Seal two independent seller checks before launch. Use the digest of the original `TESTUSER_` registration name for `sellerPin` and the namespaced stable seller digest from an independently verified identity check for `stablePin`. Require both to belong to the same dedicated seller. Stop if evidence is missing or conflicts. Old packages without both pins cannot run.

The identity response may use exactly `TESTUSER_` or `testuser_`. Compare the entire nonempty suffix case-sensitively and independently match the stable digest. No other spelling or seller substitution is allowed. A mismatch consumes the identity slot and stops before checking registration. There is no extra identity call. This exception applies only to the isolated operator.

Use a new and empty PostgreSQL database with the ordinary committed schema on a dedicated loopback instance and private role. Initial provisioning is separate. The launcher checks the database name and all 16 migration journal entries. It never migrates. It creates a private `offer_probe` schema once with a synthetic draft snapshot, pre-dispatch intents and immutable outcomes. No application schema changes. GitHub authentication can store its ordinary encrypted account/session records in this dedicated database. No normal eBay connection or access/refresh credentials are stored. The eBay access grant is process-local. No refresh path is exposed. The private configuration and database remain sensitive.

Use one browser-led consent for the base scope, `sell.account.readonly` and `sell.inventory`. The operator pins these separately from ordinary application grants. Like the current OAuth flow, a missing scope field in a successful token response retains the requested set. Any explicit mismatch stops. The inventory grant is broader than this operation. Only the following sequence is implemented.

| Slot | Request | Required evidence |
| --- | --- | --- |
| 1 | Code exchange | Successful bounded user grant |
| 2 | Trading GetUser | Pinned registration name under the two-prefix rule and exact preverified stable identity |
| 3–4 | Account privilege and opted-in programs, one each | Registered seller, no reported zero quantity limit, business-policy enrollment |
| 5 | Inventory collection, limit 1 and offset 0 | HTTP 200, explicit total 0, no item, continuation or contradictory data |
| 6 | One SKU PUT | Fixed synthetic title and quantity 1, clean 204 or narrowly accepted 200 |
| 7 | Same SKU GET | Exact title, SKU and one-unit shipping check below. No extra product, group or catalog information |
| 8 | Offer POST | HTTP 201 with one bounded decimal ID saved before continuing |
| 9 | GET that offer ID | HTTP 200, identical reference, SKU, US site, fixed-price format and explicit `status=UNPUBLISHED` |

The owner separately confirms the item and offer steps after the first four checks. No price, photos, category, location, policy definitions or catalog identifiers are sent. Catalog details are disabled on the offer. No extra calls, retries, redirects, alternate sellers, fallback reads, publication or deletion. Responses use conservative subsets of the documented shapes. A legitimate extra field, a warning, an ambiguous empty response or a nondecimal offer ID can stop the diagnostic.

### Single-unit shipping check

The [Inventory API v1.18.5 specification](https://developer.ebay.com/api-docs/master/sell/inventory/openapi/3/sell_inventory_v1_oas3.json) links the successful `getInventoryItem` response to `InventoryItemWithSkuLocaleGroupid`, `AvailabilityWithAll` and `ShipToLocationAvailabilityWithAll`. It describes the total quantity, allocation by offer format and distribution across inventory locations. This operator applies a narrower [readback rule](../src/application/ebaySingleUnitShipping.ts) to this fixed-price test only.

| Field under `availability.shipToLocationAvailability` | Accepted evidence |
| --- | --- |
| `quantity` | Required integer 1, even when allocation is present |
| `allocationByFormat` | Absent or exactly `{"auction":0,"fixedPrice":1}` in either key order |
| `availabilityDistributions` | Absent or an empty array. The test has no approved warehouse binding |

Anything else stops before the offer. Reject partial allocations, unknown keys, populated locations, duplicate keys and noncanonical number tokens. Never infer a missing count or ignore per-location quantities that happen to sum to one. Empty distributions and a consistent allocation are permitted representations under this local policy. The specification does not promise either will appear.

The PUT remains quantity-only within shipping. An earlier read that recorded an extra shipping field did not record its name or value. Synthetic examples cannot establish what it contained. A match confers no ownership or permission to reuse a consumed attempt. A seller with an existing item still fails the empty-seller prerequisite.

### Verify the recorded offer

Use the [shared readback check](../src/application/ebayOfferReadback.ts) only after the seller and recorded creation reference have been verified. The operator requires a decimal string ID from HTTP 201, then reads that exact ID once. Require a complete HTTP 200 JSON response, exact ID and SKU, `EBAY_US`, `FIXED_PRICE` and `UNPUBLISHED`. Reject listing evidence even when null, errors, nonempty warnings, duplicate keys and unknown fields.

| Allowed shape | Additional fields |
| --- | --- |
| Minimal | Catalog inclusion absent or false |
| Empty policy and pricing objects | Catalog inclusion and buyer privacy both explicitly false, duration `GTC`, `listingPolicies: {}` and `pricingSummary: {}` |
| Explicit disabled settings | Same as the previous row except `listingPolicies` contains only `eBayPlusIfEligible: false` and `tax` contains only `applyTax: false` |

An empty warnings array is optional for each shape. Require literal booleans. Never mix partial sets, discard policy IDs or infer a missing tax flag. These are local acceptance rules for the one-unit US test draft. The [Inventory API specification](https://developer.ebay.com/develop/api/spec/inventory_api.json) describes both flags but does not guarantee their values. Disabling the seller tax table does not determine taxes due. No readback metadata is added to a write.

An accepted observation establishes the offer state at read time only. A failed read leaves the original ID and consumed intent intact. No result licenses another creation or proves that an offer is unique. A failed lookup, including HTTP 404, never counts as an empty inventory check.

## Safety and recovery

- Launch requires Node 24, clean checkout, pinned head/tree/lockfile and sealed private configuration. A one-use file precedes database access. An existing probe schema also refuses restart. Neither is a substitute for a new operator review after failure.
- Consent expires within ten minutes. Exchange through final readback, including the second confirmation, has 120 seconds total. Per-call limit is 15 seconds and 64 KiB of uncompressed response, stricter than the proposed 256 KiB ceiling. Require at least 150 seconds of access life at the item write. The earlier activation expiry always wins.
- Each slot checks source, signed-in owner context, draft, seller and applicable grant/previous acknowledgements. Check database time after locking. Never hold a transaction during HTTP. The last-check-to-network race remains.
- Observe the [journal](../scripts/offer-probe/journal.ts) privately. A reserved slot stays spent if the reply, local commit or process is lost. An intent without an outcome means dispatch and settlement may be unknown. A transport finish means bytes were handed to the local transport, with no guarantee of provider receipt. The [report](../scripts/offer-probe/workflow.ts) keeps intent, dispatch, response status, settlement and acknowledgement separate. A late observation may be retained without acceptance.
- An apparent match cannot confer remote ownership, a usable media receipt or new write permission. Successful observation applies only to this test instant. No follow-up by SKU, automatic recovery or cleanup. Even one remaining server-side record matters. Quarantine the test seller, private database and history for separately authorized disposition. Never delete a marker to resume. Sign out normally, confirm protected access is gone and stop the exact launcher after settlement.

## Offline regressions

Use an isolated checkout without environment files, locked dependencies and the [disposable database setup](../README.md#validation).

```sh
npm test -- src/test/offerProbe.test.ts src/test/offerProbeTransport.test.ts
npm run test:integration -- src/test/offerProbe.integration.test.ts
npm run test:e2e -- e2e/disposable-offer.spec.ts
npm run check
```

The integration suite uses signed synthetic Better Auth sessions and generated databases. It substitutes the provider transport and the GitHub return. The transport tests use in-memory events. Chromium checks form submission with an intercepted HTTPS document and a loopback listener. No actual authorization, trusted certificate, real offer or remote acceptance is established.
