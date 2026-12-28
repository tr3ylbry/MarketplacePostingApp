# Marketplace Posting Assistant

**Browser prototype** · React, Vite and local browser storage. For the current product, start with the [full-stack local release](https://github.com/tr3ylbry/MarketplacePostingApp/tree/25f8431f13a558dac8e9c665b95f571a4742ec37).

Prepare one listing, tailor it for different marketplaces and keep track of where it was posted. When the item sells, the seller still decides which ads to remove.

**[See a two-minute walkthrough](https://github.com/tr3ylbry/MarketplacePostingApp/blob/25f8431f13a558dac8e9c665b95f571a4742ec37/docs/demo/README.md)** · [Full-stack architecture](https://github.com/tr3ylbry/MarketplacePostingApp/blob/25f8431f13a558dac8e9c665b95f571a4742ec37/docs/architecture.md) · [Local release scope](https://github.com/tr3ylbry/MarketplacePostingApp/blob/25f8431f13a558dac8e9c665b95f571a4742ec37/docs/v1-readiness.md)

The walkthrough follows a chorus pedal from saved inventory to a sale. It uses generated records and simulated services. No account or live ad is involved.

## Which version am I looking at?

| Location | What it demonstrates |
| --- | --- |
| Browser prototype (this checkout) | Draft locally, switch between eBay and Reverb previews, and copy formatted fields. No sign-in or server database. |
| [Full-stack snapshot](https://github.com/tr3ylbry/MarketplacePostingApp/tree/25f8431f13a558dac8e9c665b95f571a4742ec37) from `tbryant/dev` | A Next.js application with account-scoped inventory, PostgreSQL, private photos and explicit handling of stale edits. Follow that snapshot's setup, not the commands below. |

The full-stack version has a separate [offline sample](https://github.com/tr3ylbry/MarketplacePostingApp/blob/25f8431f13a558dac8e9c665b95f571a4742ec37/docs/private-preview.md) and [recovery guide](https://github.com/tr3ylbry/MarketplacePostingApp/blob/25f8431f13a558dac8e9c665b95f571a4742ec37/docs/release-operations.md). Local preparation is distinct from connected Reverb draft actions. An eBay preview is not a published offer. This is not a live cross-posting service.

## Reviewing the earlier prototype

Use Node.js 24 and npm. From this directory:

```sh
npm ci
npm test
npm run build
npm run dev -- --host 127.0.0.1
```

Open the address Vite prints. Save a fictional item with a title, description and price. Switch previews, then reload in the same browser profile. The prototype stores records and image filenames, not photo files or live marketplace status.

**Moving to the full-stack app?** Back up the original browser data first. [Import local listings](https://github.com/tr3ylbry/MarketplacePostingApp/blob/25f8431f13a558dac8e9c665b95f571a4742ec37/README.md#import-existing-browser-listings) is an explicit, account-specific step. It requires the same browser profile, protocol, host and port. Starting a different version or switching Git branches does not transfer data.

## Why adapters?

A listing's price and condition shouldn't change just because the seller switched marketplaces. A title or description can still be formatted differently for each destination. Compare the [listing rules](src/domain/listing.ts), [adapters](src/platforms/index.ts) and [preview component](src/features/listings/components/PlatformPreview.tsx). The [storage layer](src/storage/listingsStorage.ts) handles persistence separately.

Tests cover the listing domain and both formatters. They do not demonstrate marketplace submission. When describing a bug, include the branch, a synthetic listing and the expected output. Never include seller records, photos with identifying details or account tokens.
