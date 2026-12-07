# Primary-only feasibility diagnostic

This manual mode is separate from the [M3 manual and browser operators](ebay-image-verification-operator.md). It reuses the [offline primary comparison and accounting](ebay-primary-feasibility-offline-wiring.md) with the fixed server-only capture and download composition. It is not an acceptance run, a new browser action, or permission to execute against real services.

## Exact input and operation

Use only an independently reviewed commit with a separately approved execution bundle. The operator checks the executing working directory, commit, tree, lockfile SHA-256, clean tracked files and missing or shadowed source. It repeats those checks before confirmation, after derivation and before the final SQL checks. The lockfile hash identifies reviewed dependency metadata, not the installed bytes. A future execution preflight must separately verify the installed versions.

The bundle is strict JSON, at most 4 KiB, in a regular owner-only file. The reviewed executor will seal the exact bytes and supply these pins privately:

| Section | Required values |
| --- | --- |
| Fixed controls | `mode: "primary-feasibility-manual-v1"`, `requestCeiling: 2`, `fixtureReadCeiling: 1` |
| Executing source | `checkout.head`, `checkout.tree`, `checkout.lockfile` |
| Local context | `database`, `sessionHash`, and `binding` with owner, listing and image IDs, listing version, connection ID/version, seller key, config and grant hashes, source version, image order 0 |
| Exact generated fixture | `sourceDigest`, `derivativeDigest`, `derivativeRecipe`, `comparisonRecipe` |

The bundle must not contain a cookie, token, URL, image bytes, private image pathname or alternate strategy. There is no manifest issuer or activation endpoint in this change. Do not invent a bundle, reuse a prior seal or reissue an early stop.

The command shape below is for a **future, separately approved** package, not an instruction to run it now.

```bash
node --conditions=react-server --import tsx scripts/ebay-image-verification.ts \
  --approve-primary-one-post-one-get \
  --approval-bundle /absolute/path/to/approved-bundle.json \
  --bundle-sha256 APPROVED_EXACT_SHA256
```

The owner uses the [existing private terminal handoff](local-session-handoff.md) for the secure loopback session cookie and confirms the exact bundle with `approve:<bundle SHA-256>` at the second hidden prompt. No cookie, code, or token goes into arguments, shell history or output. Genuine signed session checks are read-only. The existing verified seller and the exact base plus `sell.inventory` Sandbox grant must qualify without consent or identity calls. Before confirmation require at least 150 seconds of access lifetime and a live refresh expiry. No refresh is performed.

The database verifier checks the selected local database and every ordered journal hash and timestamp for migrations 0000–0015. It never migrates or repairs. A later execution package must separately verify the target and catalog, and obtain explicit approval to apply 0015 only if it is the sole pending migration.

## Two HTTP slots, no recovery send

1. One authenticated Sandbox image-create POST with the exact freshly prepared derivative. Existing owner-scoped source retention is committed before a single logical private fixture read. This storage step is separate from the two diagnostic HTTP slots. The bounded derivation must reproduce both approved digests and the codec recipe.
2. At most one anonymous GET of the literal primary `imageUrl` from that same response. The operation-local query is opaque and unmodified. A missing, invalid or expired primary is a refusal even if a maximum URL exists. No maximum fallback, Location request, redirect, retry, alternate address, `getImage`, or Inventory call. The GET performs its own bounded DNS and pinned TLS check. This mode adds no standalone DNS precheck.

Committed or uncertain request intents consume permission, whether the network result is known or not. The plan digest binds the consumed action in the existing ledger. Committed source/derivative fences and the one verification per upload also survive restarts. Final SQL checks use current time after the blocking locks just before POST, just before GET and after comparison. Neither SQL nor the checkout check can make the final check and external network send atomic. The existing short window and cancellation checks remain.

## Verdict and settlement

A match requires POST 201, a settled bounded primary GET 200, two exact 500×600 RGB8 decodes with identical samples under the full `ordinary-rgb-exact-v1` recipe, current context after comparison, recorded acknowledgement and consistent accounting. The encoded width and height are header claims. A 334×400 claim is a refusal before native response decoding. No tolerance, conversion to a different geometry or comparison fallback is allowed.

The report separates committed intents, observed statuses, the early result's settlement, actual operation settlement, comparison and acknowledgement. An observed bounded GET 200 may survive cancellation from the same owner, upload, verification and spent intent. It cannot produce a match or restore a slot. Unknown accounting does not mean unused. No complete URL, query, raw DNS data, credential or pixel bytes are reported. There is no visual evidence persistence, receipt, association or automatic cleanup.

A synthetic match leaves normal EPS transport, real usable-media admission and Inventory writes disabled. Resource identity, Inventory consumer eligibility, general-photo validation and usable lifetime/recovery remain open. Next gates are independent review and merge approval, a separate migration decision if needed, a separately sealed two-request Sandbox run, then an admission decision. Cleanup after actual settlement and the persisted deadline needs separate approval. Neither local cleanup nor provider expiry proves remote erasure.

## Synthetic verification

With the [usual disposable PostgreSQL test setup](../README.md#validation) and no private configuration, run:

```bash
npx vitest run src/test/primaryFeasibilityPlan.test.ts src/test/imageVerificationEntry.test.ts src/test/ebay/primaryFeasibilityReport.test.ts
npx vitest run --config vitest.integration.config.ts src/infrastructure/ebay/primaryFeasibilityEntry.integration.test.ts
npm run check
```

The command tests use synthetic Better Auth sessions, generated PNGs, fake private storage, fixed local DNS/HTTP/TLS fixtures and unique disposable PostgreSQL child databases. External services are not allowed. The expiry assertions verify a live session before a real database lock wait, the observed wait, and the authoritative refusal after expiry. This establishes local mechanics only, not service behavior or permission to run the diagnostic.
