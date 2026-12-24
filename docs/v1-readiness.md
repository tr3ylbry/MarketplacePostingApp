# V1 release decision · Local listing preparation

**Ready for local use and an offline demonstration.** The seller prepares a listing once, reviews destination-specific copy and photos, and records manual posting progress. The seller controls every external ad. A sold status is a reminder to check outstanding ads and never closes them automatically.

## What ships

| Local task | What the seller can rely on |
| --- | --- |
| Manage inventory | Create, edit, filter and reopen saved items on desktop or mobile. Resolve conflicting edits before saving. |
| Prepare a handoff | Choose destinations, review warnings, copy listing text and download organized photo bundles. Check the original files for personal details before sharing. |
| Track a sale | Record manual posting notes separately for each site. After a sale, check each site before clearing its note. |
| Prepare eBay | Inspect the saved local draft and proposed US offer fields without sending it. No seller connection is needed for the preview. |

**Deferred beyond V1.** Automated eBay submission, inventory changes, photo transfer, publication and remote cleanup remain disabled. The existing-item simulations and prior test-seller results below are engineering evidence only. Another test item, a live offer lookup and resolution of ambiguous responses are not release requirements for this scope. Any later integration must retain the [existing safeguards](ebay-existing-item-offers.md) and receive separate approval.

Existing connected features, including explicit Reverb draft actions and eBay readiness checks, are outside the offline demo. Use only generated data for a presentation. The full application needs its configured services. The standalone sample does not.

## Release evidence

The product baseline is [development merge e85ceae](https://github.com/tr3ylbry/MarketplacePostingApp/commit/e85ceaef1efdee63a1dc29997edc0f5257f8e563). Its [post-merge validation](https://github.com/tr3ylbry/MarketplacePostingApp/actions/runs/51576954749) passed lint, type checking, build, 3,292 unit and component tests, 1,210 database tests and 29 Chromium workflows. Those results cover isolated services and simulated providers. They do not certify a hosted environment or a live account.

For a presentation, open the [offline sample](private-preview.md) or show the [illustrated app walkthrough](demo/README.md). For a local installation, follow the [setup guide](../README.md) and [recovery procedure](release-operations.md). No deployment is part of this release.

## Local release review

| Check | Evidence required | Stop or recovery |
| --- | --- | --- |
| Saved inventory | An owner can create, edit, change local status, filter by status and title, reopen and remove synthetic inventory. A second owner cannot read it. | Preserve the current edit on errors. Review newer fields and choose overlapping values. Verify stale deletes leave photos intact. |
| Listing amounts and navigation | Type 19.95 one character at a time. Check zero shipping and a grouped acquisition cost. Save, reopen and verify cents. Try invalid input and conflicting edits from two tabs. | Reject signs, misplaced separators and fractional cents. Invalid entries stay editable. The editor's Create A Listing and Edit & Delete buttons must prompt before discarding changes. The main navigation must also prompt on unsaved form edits. Save explicitly before signing out, using browser history or closing the tab. |
| Marketplace selection | Change destinations, save and reload. Check hidden fields, private files and existing links survive. ZIP entries follow saved order and folder limits. | Choose separate numbered parts for an oversized ZIP. Check originals for private metadata before manual sharing. |
| Manual posts | Combine destination, status and title filters. Mark one manual site, reload and confirm other notes remain independent. | Check outstanding ads after sale or deselection. Clearing a note must leave imported history alone. |
| Reverb | Review an explicit draft, check it, handle a missing draft and verify deliberate replacement with fakes. Compare provider counters across local edits and navigation. | An uncertain create needs status reconciliation. Conflicting shop or listing identity requires private review. Never infer a missing draft from an empty local result. |
| eBay | Review the local US offer without a photo. In the isolated build test creation, verification by saved ID, uncertain creation and guarded simulated removal. | No ordinary Inventory writes or publication. Without a confirmed ID, preserve the attempt and do not try a second creation. |
| Failure handling | Confirm sign-out, replay rejection, session expiry, cancellation and the absence of extra requests. | Stop on missing history. Never edit a consumed action to restart it. |

Run [the isolated walkthrough](isolated-walkthrough.md) and [the offer simulation](ebay-preparation.md#exercise-an-unpublished-offer-locally) against synthetic data. Run the [full check](../README.md#validation) in a clean tree with no personal environment files and a disposable database. Keep the test database, storage and provider processes separate from development. Record the tested tree, counts, command exit and any failed attempts. Verify CI on the submitted revision before integration.

## eBay acceptance and limits

One dedicated Sandbox seller completed this sequence across separate, bounded attempts. The checks below do not describe a single uninterrupted run.

| Check | Result | Limit |
| --- | --- | --- |
| Business Policies enrollment | Confirmed by a subsequent read after the enrollment submission | Does not verify every policy, location or seller |
| Existing item | One item write was acknowledged. The first verification stopped. Two subsequent inspection errors and a shipping mismatch preceded an exact one-unit match. | No second item write. The [shipping rule](ebay-disposable-offer-operator.md#single-unit-shipping-check) does not establish ownership. |
| Unpublished offer | A separate test acknowledged creation and retained its ID. Earlier reads were refused. A later authenticated read of that same ID matched the seller, SKU, US fixed-price offer and explicit unpublished status. | No publication. The accepted record does not distinguish which [response shape](ebay-disposable-offer-operator.md#verify-the-recorded-offer) matched or establish historical field values. |

All previous attempts are spent. The test item and draft may remain. Keep the records for private review. Do not reuse the seller as an empty fixture, repeat enrollment or recreate the offer. The dedicated seller's prior exception for an ambiguous lookup does not apply to V1.

The V1 application supports local eBay preparation. The simulator covers creation, recovery and guarded removal with fake records. Ordinary eBay writes still require a separate decision on [ownership and concurrent changes](ebay-inventory-lifecycle-design.md), durable recovery and deletion safety. Automatic eBay photos and live publication remain outside this release path.

The [existing-item offer workflow](ebay-existing-item-offers.md) adds local history and tests the server-side creation and recovery rules with two simulations. The managed path assumes conditional creation. The single-seller path requires an explicit item selection, separate confirmation of exclusive use and immediate rechecks. It cannot prevent changes by another client. The ordinary app has no marketplace sender for this workflow.

## Recovery rehearsal

For a disposable rehearsal, use a fresh private PostgreSQL instance with no mounts from development. Use the locked migrations and synthetic identities only. Do not run the app, cleanup or an operator against the restored copy.

1. Apply the committed schema to the empty source. Seed a synthetic owner, one saved listing with eBay and Reverb selected, a generated image, a connection with a synthetic encrypted value, a Reverb request with a possible submission and no confirmed ID, and a future image cleanup deadline. Hold the synthetic photo copy and key separately.
2. Take a PostgreSQL custom-format dump. Restore it into a second empty database created from template0. Use a single transaction, stop on any error and keep the original intact. Keep all data inside the disposable environment.
3. Compare every source migration hash and timestamp in order with both journals. Check that the expected triggers are enabled. At migration 0017 the baseline has 18 entries with seven normal-media triggers, nine Inventory triggers and the unique consumed-action index. Include one simulated offer with a lost response in the source. Compare the complete offer history, seller hold and owner-only review status after restore. Verify owner-only listing access, unchanged selections, the outstanding request and the exact future deadline.
4. Record only counts and outcomes. Remove the disposable instance after verification. Verify the generated photo bytes and retention deadline, access to the synthetic encrypted value and all four rejection controls. This exercise cannot establish real backup or key availability.

For real recovery, first suspend mutations and cleanup. Preserve the old database, retained objects and evidence. Restore offline to a separate target only under explicit approval. Check database identity, migration history, role permissions, private object inventory and key availability independently. Reconcile the gap after the backup. Missing later actions, conflicting evidence or lost key material keep affected operations blocked. Never use a rollback to clear uncertainty or silently replay work.

## Before hosting the application

The [private sample plan](private-preview.md) covers a synthetic file only. The following gates still apply to the working application.

The supported workflow is local. The following work requires a separate environment decision and verification.

- Choose a private access boundary and named owners. Isolate database roles, private storage, callbacks and keys per environment. No development data, test sign-in shortcuts, manual operators or borrowed credentials in preview. Keep the loopback-only eBay configuration closed.
- Establish backup frequency, recovery targets, retention/disposition owners and an encrypted-key recovery rehearsal. Test restoration and migration in isolation before approving any change to a persistent environment.
- Verify redaction at both application and hosting layers, including callback requests. Do not log request bodies, signed links, credentials or seller details. Track bounded error categories, refusals, pending work and cleanup age. Check rate controls and storage quotas under the intended deployment model.
- Review [dependency findings](dependency-audit.md), verify signed-in owner isolation and sign-out on the intended origin, then record an explicit release decision. An approved private preview would still be separate from a public launch.

## Existing-item browser regression

In the isolated test build, run `npm run test:e2e -- e2e/offer-selection.spec.ts` with a fresh disposable test database and the [walkthrough prerequisites](isolated-walkthrough.md). The test runner pins a synthetic seller and listing for each scenario. An ordinary unpinned draft must show no selection rehearsal.

Four same-title choices exercise SKU selection, both confirmations and the real local persistence rules with a fake seller service. A competing offer and an ambiguous 404 must each stop before a write intent. An explicit empty collection permits a simulated create followed by saved-ID verification in a fresh session. A lost response must leave a seller hold across reload. The test tables belong only to the isolated launcher. These checks cannot establish real seller eligibility or authorize marketplace traffic.
