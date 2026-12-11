# Redacted eBay callback observation

The [same-tab reauthorization-only operator](ebay-browser-reauthorization.md)
also uses this recorder under its own sealed activation and two-request
ceiling. Unlike the older manual handoff below, it returns no browser URL if
arming fails after the state commit. Its durable activation stays consumed.

This opt-in records a single local media-consent callback investigation. It does not start the app, authorize consent, change callback responses, relax authentication or add any provider requests. It never enables capture, real media admission or Inventory writes. Do not use it without separate approval for a fresh exact-reviewed consent attempt.

## Scope and arming

The observer is off unless `STAGE9B_CALLBACK_DIAGNOSTIC_DIR` points to a fresh canonical, owner-only directory (0700). Supply the **same** directory and the existing intended `STAGE9B_PREFLIGHT_SELLER_KEY` privately to both the approved loopback launcher and the existing manual consent-only command. Neither belongs in the browser. The server requires a Sandbox development process, literal loopback PostgreSQL, the exact local HTTPS origin and the reviewed HTTPS launcher marker. Production, hosted and browser image-operator mode cannot enable it. Nothing in ordinary navigation arms it.

The manual command creates `armed.json` once, after its existing media-consent state commit and before opening the default browser. The only value there is that state's existing expiry. Use the same Chrome profile and signed session throughout any separately approved run. Do not use a second authorization or another owner within the window. Do not reuse, clear or recreate the directory to reinterpret a stopped attempt. The recorder is observational. A file failure does not change the OAuth outcome, and an absent or unusable arm cannot provide callback evidence. Never use the recorder as a prerequisite bypass or as permission for another attempt.

## Reading the evidence

- `unbound-*` records the first observation per phase on the accepted/declined routes. Arrival is stamped before the local-operator routing gate. Origin, method or parameter refusal, routing or session failure, provider error, a decline without state and unconfirmed consumption can all stop without proof of the initiating state. Keep these entries separate from the verified timeline. Ordinary callback request logging remains suppressed.
- `bound-*` is claimed once, only after the existing database transaction returns successful state consumption, with the pinned seller, exact media profile and original expiry matching the arm. PostgreSQL still authenticates and binds the real state to the owner, signed session, configuration and current connection version. The arm's timestamp is a window selector, not a new OAuth identifier or a source of authority. An overlapping authorization invalidates attribution to the intended attempt. No matched timeline is fabricated from a banner, mere arrival, or arbitrary request input.
- A valid decline can consume state without a provider call. A rejected code can also follow consumption. Exchange and GetUser start and result are distinct. `saved` is written only after the existing conditional write is acknowledged. `save-unconfirmed` does not establish that storage failed or that a retry is safe. The 409 from the separate read-only preflight is not a callback outcome.
- A missing arrival entry cannot explain a browser navigation, misregistered return, TLS or listener failure, or evidence I/O failure. Report only what was observed. There is no live acceptance evidence in this change.

Each phase file is written at most once and contains just the phase and an ISO timestamp. The arm and its bounded set of phase files together are below 4 KiB. Files use owner-only permissions, with no overwrites or symlink following. Recording stops at the original ten-minute state expiry. Retain or remove the private result separately after review. No URL, query content, headers, codes, cookies, credentials, hashes, session/owner/seller identifiers, provider bodies or raw errors are captured.

## Synthetic verification

Run `npm test -- src/infrastructure/ebay/callbackDiagnostic.test.ts src/application/ebayCallback.test.ts` for the recorder and handler controls. Run `npm run test:integration -- src/infrastructure/ebay/callbackDiagnostic.integration.test.ts` with a synthetic `TEST_DATABASE_URL` pointing to a disposable loopback database ending in `_test`. The integration suite creates its own migrated child database, uses signed Better Auth sessions and fake exchange/GetUser, and never constructs the real provider client. Do not use development data or configuration for either command.
