# V1 release and recovery guide

The supported environment is local. A reviewer can verify this guide without a real account, private photos or a hosted deployment. A preview requires a separate decision.

## Rehearse database recovery

Use a clean checkout with Node 24, the locked dependencies, local Docker on a Unix socket and an already installed PostgreSQL 18 image. Run from the project root.

```sh
env -i HOME="$HOME" PATH="$PATH" node --import tsx scripts/rehearse-recovery.ts
```

[The rehearsal](../scripts/rehearse-recovery.ts) accepts no arguments or database URL. It refuses inherited PostgreSQL or Docker overrides. It creates its own instance on a dynamically assigned loopback port with a new password and memory-backed storage. There are no host data mounts or image pulls. Only the new source database receives migrations and synthetic writes. A custom-format dump stays inside the instance. The script restores it into an empty database from template0 in a single transaction. Both comparisons use read-only connections.

At the current baseline a pass exits 0 and reports all of the following.

- The ordered hashes and timestamps match all 18 committed migrations on both copies. Seven normal-media guard names are present and enabled.
- The same listing, destinations and one OfferUp note survive. A generated PNG stored separately in memory matches the restored path, media type, length and independent SHA-256 digest. Its retention deadline is unchanged. A second owner cannot read the listing through the application repository.
- The [simulated eBay offer](../scripts/recovery-offer.ts) loses its response after one submission against a selected test SKU. Both databases must preserve the same resource, consumed action, intent, conflict and uncertainty without a remote ID. The seller hold remains. The owner sees a review requirement and the other user sees no offer history. Nine Inventory triggers must be enabled on the expected tables and the consumed-action index must still enforce uniqueness. The restored database receives no new submission or recovery call.
- One attempted Reverb creation still has no confirmed external ID. It needs reconciliation. The future cleanup deadline is unchanged.
- A test credential generated for this process can be read through the restored connection metadata using a separately held temporary key and the correct owner and environment. The other owner cannot see the connection or photo.
- Four negative controls fail as expected on both copies. Truncated and same-size damaged PNG copies are rejected. Neither the wrong owner context nor an unrelated temporary key can decrypt the test credential.
- The script reports elapsed milliseconds for dump, database creation and restore, excluding startup and verification. It stopped its own auto-removing instance.

A failure exits nonzero and reports the stage without dumping rows or database errors. If stopped externally, verify whether the rehearsal instance remains. Identify it by its unique container ID, disposable source database and temporary mounts before stopping anything. Never select an instance by image name alone. Never run migrations, cleanup jobs or a marketplace operator against a restored copy to “see if it works.”

The object copy, expected digest and temporary key exist only in this process, separate from the PostgreSQL dump. This models having an independent backup. It cannot prove real storage availability, backup integrity after a disaster, production key custody, role permissions or recovery of later transactions. Timing for one tiny sample cannot predict an outage duration. No private account, configured key or network storage is used.

## When a real restore might be necessary

1. **Contain.** The operator pauses mutations, sends and cleanup across all clients. Preserve the original data, relevant backup times and request history. Keep read-only access limited to authorized owners.
2. **Establish scope.** Identify the last trustworthy database snapshot, object inventory, necessary key versions and any later operations. Obtain approval before touching a real target. Stop if the destination or ownership is uncertain.
3. **Restore separately.** Keep writes disabled. An authorized reviewer verifies the migration journal, enabled guards, owner boundaries, outstanding requests and retention deadlines. Independently verify access to private objects and keys. A restored database alone cannot establish those facts.
4. **Reconcile the gap.** Treat missing later requests, mismatched shop identities, unresolved uploads and unknown offers as potentially submitted. Preserve evidence outside the rollback window. Never clear a fence or retry from a missing row. Separate authorization is needed for external checks.
5. **Decide.** Record the verified snapshot time, potential loss window, unresolved actions and owners responsible. Reopen only reviewed functions with a named decision maker. Keep affected writes closed when history is incomplete.

## Private application preview decision

For a static walkthrough only, follow the [zero-cost private sample plan](private-preview.md). The working app still requires every gate below.

| Before any preview | Evidence the reviewer needs | If missing |
| --- | --- | --- |
| Access boundary | Named testers, access restriction, dedicated origin, correct sign-in and sign-out, cross-owner refusals | Stay local |
| Data separation | Separate database role, private object store and keys. No development data or shared test authentication | Block launch |
| External effects | Test shortcuts and manual operators absent from deployed routes. No borrowed grants. Local-only eBay callbacks stay closed | Block affected integrations |
| Logging and limits | Inspect hosting and application logs with synthetic failures. Exclude query strings, cookies, signed links and payloads. Test throttling across instances and set storage quotas | Resolve before inviting testers |
| Recovery | Agree acceptable data loss and downtime, backup cadence, retention, key recovery and cleanup owner. Time a separate restore and verify object bytes | No persistent user data |
| Release | Review [known dependency findings](dependency-audit.md), exact revision, test outcomes, rollback procedure and outstanding risks | Record a hold and responsible owner |

The first hosting decision is whether a private preview is necessary at all. A local synthetic demonstration can be shared as [screenshots and a walkthrough](demo/README.md) without exposing the app. Approving a private preview would still leave public access and live marketplace actions separate.
