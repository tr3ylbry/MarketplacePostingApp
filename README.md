# Marketplace Posting Assistant

Prepare one listing, tailor it for different marketplaces and keep track of where it was posted. When the item sells, the seller still decides which ads to remove.

**[See a two-minute walkthrough](https://github.com/tr3ylbry/MarketplacePostingApp/blob/25f8431f13a558dac8e9c665b95f571a4742ec37/docs/demo/README.md)** · [Full-stack architecture](https://github.com/tr3ylbry/MarketplacePostingApp/blob/25f8431f13a558dac8e9c665b95f571a4742ec37/docs/architecture.md) · [Local release scope](https://github.com/tr3ylbry/MarketplacePostingApp/blob/25f8431f13a558dac8e9c665b95f571a4742ec37/docs/v1-readiness.md)

The walkthrough follows a chorus pedal from saved inventory to a sale. It uses generated records and simulated services. No account or live ad is involved.

## Which version am I looking at?

| Location | What it demonstrates |
| --- | --- |
| `main`, this page | The earlier React and Vite prototype. Draft locally, switch between eBay and Reverb previews, and copy formatted fields. |
| [Full-stack snapshot](https://github.com/tr3ylbry/MarketplacePostingApp/tree/25f8431f13a558dac8e9c665b95f571a4742ec37) from `tbryant/dev` | A Next.js application with account-scoped inventory, PostgreSQL, private photos and explicit handling of stale edits. Follow that snapshot's setup, not the commands below. |

The full-stack version has a separate [offline sample](https://github.com/tr3ylbry/MarketplacePostingApp/blob/25f8431f13a558dac8e9c665b95f571a4742ec37/docs/private-preview.md) and [recovery guide](https://github.com/tr3ylbry/MarketplacePostingApp/blob/25f8431f13a558dac8e9c665b95f571a4742ec37/docs/release-operations.md). Local preparation is distinct from connected Reverb draft actions. An eBay preview is not a published offer. This is not a live cross-posting service.

## Reviewing the earlier prototype

**Known installation issue on `main`:** the [lockfile](package-lock.json) pairs Vite 8.0.8 with `@vitejs/plugin-react` 4.7.0, which declares support only through Vite 7. A clean-install dry run with npm 11.16.0 fails dependency resolution. For a working tour without a local installation, use the [illustrated walkthrough](https://github.com/tr3ylbry/MarketplacePostingApp/blob/25f8431f13a558dac8e9c665b95f571a4742ec37/docs/demo/README.md). There is no need to force an install.

In an existing compatible prototype environment, run `npm run dev` and open the local address Vite prints. Enter a fictional item, select the listing and switch previews. Refresh in the same browser profile to check persistence. Data lives in browser storage. Clearing site data can remove it; it is not synced across devices.

## Why adapters?

A listing's price and condition shouldn't change just because the seller switched marketplaces. A title or description can still be formatted differently for each destination. Compare the [listing rules](src/domain/listing.ts), [adapters](src/platforms/index.ts) and [preview component](src/features/listings/components/PlatformPreview.tsx). The [storage layer](src/storage/listingsStorage.ts) handles persistence separately.

The prototype's test and build scripts are `npm test` and `npm run build`. Both require a working dependency setup.

Tests cover the listing domain and both formatters. They do not demonstrate marketplace submission. When describing a bug, include the branch, a synthetic listing and the expected output. Never include seller records, photos with identifying details or account tokens.
