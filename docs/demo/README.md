# One listing, five destinations

A seller has one chorus pedal and several ways to sell it. The hard part is knowing which ads still need attention after it sells. This walkthrough uses generated records in a local build. All accounts, provider responses and storage are simulated.

## A two-minute demo

**0:00–0:25 · Find the item.** Open Saved listings. Set Marketplace filter to OfferUp and choose **Apply filters**. The three cards show where the seller plans to post. Open Midnight chorus pedal. Its local status is still draft.

![Inventory with three items selected for OfferUp and each item’s other destinations](demo-inventory.png)

**0:25–0:55 · Prepare the copy.** Follow **Review copy and photo order**. Jump to Craigslist. The app points out missing contact and location fields before the seller copies anything. Switch to the combined OfferUp and Facebook preview. Their copy can overlap, but each has its own photo limit and posting note. No external site needs to be opened for this demo.

**0:55–1:25 · Record a manual post.** Imagine the seller posted on OfferUp. Choose **Mark as posted** for OfferUp and reload. Facebook has no note. The timestamp tells us when the owner checked the item off. It cannot tell us whether the ad is still live. eBay offers a local preview. Reverb shows its saved connection status.

![The listing shows an eBay preview, disconnected Reverb and a manual posting note for OfferUp](demo-progress.png)

**1:25–2:00 · Close the loop on mobile.** Change Local status to sold and save it. The seller gets a reminder about the outstanding ad. Return to Saved listings, apply **sold** and **Has manual posting notes**, then choose **Review posting notes**. In actual use the seller checks the site and ends the ad there. For this simulated walkthrough, choose **Clear note** to model that step. Reload to verify the note is gone. The saved listing stays sold.

![Mobile reminder to check open ads with the OfferUp note still present](demo-sold.png)

## The engineering decision

A single “published” badge would mix different kinds of evidence. The page keeps them separate.

| What the seller sees | What the app knows | How to recover |
| --- | --- | --- |
| Selected destination | The owner wants preview copy or a photo folder | Change the selection in Edit listing |
| Marked posted | The owner recorded a manual step | Check the actual site, then clear the local note when appropriate |
| Reverb draft on file | A previous provider check returned a draft | Refresh status explicitly before deciding what to do next |
| Reverb outcome uncertain | The request might have gone through | Reconcile the original attempt before creating anything else |
| eBay local preview | The saved data can be formatted for review | Review missing fields locally. No live offer has been created by the preview |
| Sold locally | The owner changed the inventory status | Check each remaining ad separately |

Two tabs can disagree. The server checks both the signed-in owner and the version the seller actually saw. When two tabs mark a post at the same time, only one can advance the version. A stale tab gets a prompt to reload. A test also proves that clearing a note leaves earlier imported publication records intact.

## Replay and evidence

Use the [isolated test setup](../isolated-walkthrough.md) with a disposable database and no personal configuration. Run from the repository root.

```sh
npm run test:e2e -- e2e/inventory.spec.ts --grep 'manual posting notes'
```

[The Chromium workflow](../../e2e/inventory.spec.ts) seeds the items and exercises the same actions, including a 320-pixel viewport. It compares simulated provider counters before and after. The three screenshots are captured from page sections in the test output directory. Timestamps and card order may differ. Review generated images before sharing them. Keep browser traces, sign-in screens and local configuration private.

For an example with a connected simulated shop, replay [one listing across two marketplaces](../isolated-walkthrough.md#one-listing-across-two-marketplaces). For the design behind the data flow, see [architecture](../architecture.md). There is no public deployment or live publishing demonstration here.
