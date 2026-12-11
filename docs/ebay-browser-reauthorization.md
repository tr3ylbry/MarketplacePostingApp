# Same-tab Sandbox reauthorization only

This operator mode is local and separately approved. Synthetic success proves
the local handoff and callback behavior, not what happened after eBay sign-in
in the stopped attempt. It does not authorize a fresh attempt.

## Approval and launch

Use a clean, independently reviewed checkout and its locked installed
dependencies. The private approval package must seal the head, tree, lockfile,
intended loopback database, existing seller pin, and **one stable activation ID**.
Supply `STAGE9B_REAUTHORIZATION_ACTIVATION_ID`,
`STAGE9B_PREFLIGHT_SELLER_KEY`, and the fresh canonical private
`STAGE9B_CALLBACK_DIAGNOSTIC_DIR` through the approved private setup. Do not
clear or reuse a prior activation or observer directory. The launcher checks all
16 migration journal entries and never migrates. It records the activation
before starting trusted HTTPS. Relaunching with the same ID cannot create a
second activation, even after an uncertain exit. The existing activation's
Day-30 review and Day-90 disposition obligations are retained, not automatic
deletion or renewal.

The command shape is for a **future reviewed approval package**:

```text
node --conditions=react-server --import tsx scripts/local-image-operator.ts \
  --approve-reauthorization-only --reviewed-head APPROVED_SHA --reviewed-tree APPROVED_TREE
```

The reauthorization and four-request image flags are mutually exclusive.
Existing immutable recipe bindings identify the no-image activation. The server
rejects cross-mode activations and rejects fixture, run, cancellation and
cleanup requests in reauthorization mode. No new schema, scope or registered
return URL is needed.

## Owner flow and evidence

Open `https://127.0.0.1:3000/operator/ebay-image-verification` in the intended
Chrome tab. The page must show **Local Sandbox reauthorization** and only two
request slots. Sign in normally if needed. Do not copy cookies or use the old
terminal handoff. At start, the operator requires the genuine live owner
session, exact pinned seller and connection, existing base-plus-inventory
grant, live refresh credential, insufficient access lifetime, and no pending
consent. The critical context checks run under the existing locks.
Issuing consent advances the pinned connection version and supersedes that
owner's old ordinary OAuth state. It does not discard retained attempt evidence
or replace encrypted credentials before an acknowledged save.

Confirm once, then select **Authorize eBay Sandbox** once. The app navigates
that tab to the fixed Sandbox authorization endpoint. The owner checks the
intended seller, app and permissions and performs login, security and consent.
An automatic return remains the same flow. An unexpected provider landing or
missing return stops the attempt. Do not refresh, reopen, copy the URL, or
start again.

At most **one code exchange and one Trading GetUser** can be committed. Failed
and uncertain intents count. No refresh, retry, media operation, or Blob
operation is included. The [redacted callback observer](ebay-callback-observation.md)
arms after state commits and before the browser receives a URL. If arming fails,
the start remains consumed and no URL is returned.

Only the callback that successfully consumes the state can stop the attempt on
a later failure. A duplicate or unconfirmed consumption cannot stop that
callback or spend a request slot. A decline without state can stop only the
same session's still-unconsumed attempt, checked under the connection lock.
Early session and binding refusals record only a fixed unbound phase.

Verify state consumption, the bound callback phases, the conditional save, and
read-only connection/version/expiry metadata. Report committed intents
separately from provider results and save acknowledgement. A banner alone
proves none of those. Retain only coarse browser phases, not authorization or
callback URLs, query strings, cookies, credentials, or private identifiers.
Stop only the task-owned launcher and keep existing history. Real EPS
transport, usable-media admission, and Inventory writes remain disabled.
