# Keeping listing photos on a Mac

**Recommendation for [local V1](v1-readiness.md)** — Add an opt-in local photo store alongside the existing local app and PostgreSQL. This can cost **$0 in added monthly fees** if the Mac has enough space and a separate backup disk is already available. This is a proposal. Today, saving a photo still uploads it to Vercel Private Blob, even when the editor runs on the Mac.

## What the seller could do

Keep the editor on loopback. Import [Capture packs](photo-first-capture.md) transferred by private Wi-Fi or AirDrop, manage covers and order, review marketplace previews and download [ZIP bundles](photo-bundles.md) for manual posting. Keep packs and exports outside synced folders. Both can contain location metadata. The Mac must be running for access. GitHub sign-in still needs connectivity.

**Connected Reverb draft creation** needs a URL Reverb can fetch. [Provider access](../src/application/providerImageAccess.ts) retains each Blob through a 15-minute signed read plus one minute. A Mac file or loopback URL cannot serve that purpose. Block this action for local photos and offer manual export. Keep existing draft recovery available. Leave Blob-specific eBay checks, [media authorization](../drizzle/0015_normal_media_authorization.sql) and diagnostics restricted to their supported sources. Automated eBay transfer stays disabled.

If remote ingestion is essential, keep the existing private Blob workflow as an explicit alternative. Check [free limits](private-preview.md) and actual usage before choosing it. Storage, operations and transfers can exhaust allowances. For a strict $0 budget, stay local if free use cannot be guaranteed. Never expose the Mac, silently upload a copy or switch providers on error.

## Why changing a path would fail

1. The [image model](../src/domain/listingImage.ts) and [database constraint](../src/infrastructure/db/schema.ts) accept only `vercel-blob` for saved bytes. A `filename` record has no bytes. The [gallery](../src/features/listings/components/ImageGallery.tsx) and [inventory query](../src/infrastructure/repositories/drizzleListingRepository.ts) explicitly select Blob photos.
2. [Uploads](../src/features/listings/photoBatch.ts) use a reserved PUT followed by verification. The [image route](../src/app/api/listings/%5Bid%5D/images/%5BimageId%5D/route.ts) redirects authorized reads to signed URLs. The [cleanup command](../scripts/cleanup-images.ts) directly constructs the Blob adapter. Both pending uploads and deletion retries currently identify objects by path alone.

## Proposed rollout

1. **Support local files in isolation.** Add a distinct local source and a reviewed migration. Carry the provider through reservations, finalization, reads, listing deletion and cleanup. Give local keys a separate namespace. Preserve existing rows, owner checks, retention deadlines and retry rules. Update covers, previews, counts and bundles to recognize both durable sources.
2. **Protect the files.** Use an owner-only, unsynced Application Support directory outside the checkout and web root. Generate keys on the server. Reject traversal and symlinks. Authenticate same-origin PUTs, check the owned five-minute reservation, stream into a bounded temporary file, verify length, type and signature, then publish atomically without overwriting. Stream owner-authorized reads with private, no-store headers.
3. **Budget and test.** At 40 photos × 10 MiB, 100 full listings could use 39.1 GiB before exports or backups. Set a storage cap and free-space reserve, accounting for pending writes. Test with generated files and disposable PostgreSQL. Cover concurrent uploads, low disk, interrupted saves, restart, wrong-owner reads, order, ZIP contents, cleanup retries and zero external photo requests. Rerun the Blob tests.
4. **Migrate only after a restore drill.** Pause writes, sends and cleanup. Resolve pending operations and retention holds. Back up PostgreSQL and photos together to an encrypted independent disk. Keep recovery keys separately. Copy each existing Blob, verify size and SHA-256 against the source, then switch verified metadata transactionally while preserving ownership, IDs and order. Keep a private rollback map and source copies. Stop on mismatches.
5. **Verify recovery.** Restore the database and files into a separate location. Check every digest, gallery access, owner isolation and pending actions using the [recovery guide](release-operations.md). Its current rehearsal uses in-memory photo bytes. If checks fail, revert the mapping before reopening writes. Retire cloud copies only after separate approval. Repeat paired backups after each import session and rehearse restores periodically.
