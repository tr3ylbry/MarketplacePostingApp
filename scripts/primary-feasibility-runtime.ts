import "server-only";
import { and, eq, isNotNull, or } from "drizzle-orm";
import { drizzle } from "drizzle-orm/node-postgres";
import { EBAY_DISCOVERY_SCOPES, sameEbayScopes } from "../src/application/ebayConnection";
import { mediaSessionHash, realMediaDigest, type RealMediaSnapshot } from "../src/application/ebayRealMedia";
import { createPhotoDerivativeService } from "../src/application/photoDerivativeService";
import * as schema from "../src/infrastructure/db/schema";
import { ebayConfig } from "../src/infrastructure/ebay/config";
import { createPrimaryFeasibilityWorkflow, type DiagnosticImageOperation } from "../src/infrastructure/ebay/diagnosticImageWorkflow";
import { EbayTokenCipher } from "../src/infrastructure/ebay/tokenCipher";
import { DrizzleEbayConnectionRepository } from "../src/infrastructure/repositories/drizzleEbayConnectionRepository";
import { DrizzleEbayImageVerificationRepository } from "../src/infrastructure/repositories/drizzleEbayImageVerificationRepository";
import { DrizzleEbayRealMediaRepository } from "../src/infrastructure/repositories/drizzleEbayRealMediaRepository";
import { DrizzleImageRepository } from "../src/infrastructure/repositories/drizzleImageRepository";
import { DrizzleListingRepository } from "../src/infrastructure/repositories/drizzleListingRepository";
import { DrizzleMediaCaptureRepository } from "../src/infrastructure/repositories/drizzleMediaCaptureRepository";
import { captureSource } from "../src/infrastructure/storage/captureSource";
import { ORDINARY_RGB_RECIPE } from "../src/infrastructure/storage/ordinaryRgbComparison";
import { PHOTO_RECIPE, photoTransformer } from "../src/infrastructure/storage/photoDerivative/transformPhoto";
import { openLocalDatabasePool, openLocalSessionReader } from "./local-session";
import { assertVerificationDatabase, assertVerificationJournal, VerificationOperatorError, verificationFixtureTitle } from "./image-verification-context";
import type { PrimaryExecutionPlan } from "./primary-feasibility-plan";
import { readPrimaryFeasibilityAccounting } from "./primary-feasibility-accounting";
import { primaryFeasibilityReport } from "./primary-feasibility-report";

/** Fixed composition, loaded only by the explicit local manual command. */
export async function runPrimaryFeasibilityOperator(plan: PrimaryExecutionPlan, seal: string, env: NodeJS.ProcessEnv,
  cookie: string, callerSignal: AbortSignal, stillReviewed: () => void, confirmOwner: () => Promise<boolean>) {
  const { binding } = plan;
  const cancellation = new AbortController(), signal = AbortSignal.any([callerSignal, cancellation.signal]);
  const checkSource = () => { signal.throwIfAborted(); stillReviewed(); signal.throwIfAborted(); };
  checkSource();
  assertVerificationDatabase(env, plan.database);
  const config = ebayConfig(env);
  if (config.fingerprint !== binding.configHash || plan.derivativeRecipe !== PHOTO_RECIPE ||
    plan.comparisonRecipe !== ORDINARY_RGB_RECIPE) {
    throw new VerificationOperatorError("configuration");
  }
  const reader = openLocalSessionReader(env, true);
  let pool: ReturnType<typeof openLocalDatabasePool> | undefined;
  let operation: Pick<DiagnosticImageOperation, "settled" | "cancel"> | undefined;
  let fixtureReadAttempts: 0 | 1 = 0;
  let outcome: unknown, retained: Awaited<ReturnType<typeof readPrimaryFeasibilityAccounting>> | null = null;
  const verifySession = async () => {
    const actor = await reader.session(cookie);
    if (!actor || actor.ownerId !== binding.ownerId || mediaSessionHash(actor.ownerId, actor.id) !== plan.sessionHash) {
      throw new VerificationOperatorError("context");
    }
  };
  try {
    await verifySession();
    signal.throwIfAborted();
    pool = openLocalDatabasePool(env, "execution", true);
    pool.on("error", () => cancellation.abort());
    const db = drizzle(pool, { schema });
    await assertVerificationJournal(db, plan.database);
    checkSource();

    const connections = new DrizzleEbayConnectionRepository(db), listings = new DrizzleListingRepository(db);
    const fixture = await listings.getById(binding.ownerId, binding.listingId);
    const [image] = fixture?.images ?? [];
    if (!fixture || fixture.updatedAt !== binding.listingVersion || fixture.title !== verificationFixtureTitle(plan.sourceDigest) ||
      fixture.images.length !== 1 || !image || image.id !== binding.imageId || image.order !== 0 ||
      image.source.kind !== "vercel-blob" || image.source.contentType !== "image/png" || image.source.size > 1_048_576) {
      throw new VerificationOperatorError("context");
    }
    const approvedSource = image.source;
    const pending = await db.select({ id: schema.imageUploads.id }).from(schema.imageUploads)
      .where(eq(schema.imageUploads.listingId, binding.listingId)).limit(1);
    const external = await db.select({ id: schema.marketplaceListings.id }).from(schema.marketplaceListings)
      .where(and(eq(schema.marketplaceListings.listingId, binding.listingId), or(isNotNull(schema.marketplaceListings.externalListingId),
        isNotNull(schema.marketplaceListings.externalUrl), isNotNull(schema.marketplaceListings.publishedAt)))).limit(1);
    if (pending.length || external.length) throw new VerificationOperatorError("context");
    async function existingConnection(reserveMs = 0) {
      const row = await connections.connection(binding.ownerId), now = Date.now();
      const accessRemaining = Date.parse(row?.accessExpiresAt ?? "") - now;
      if (!row || row.ownerId !== binding.ownerId || row.id !== binding.connectionId || row.version !== binding.connectionVersion ||
        row.environment !== "sandbox" || row.status !== "connected" || row.configHash !== binding.configHash ||
        row.sellerId !== binding.sellerKey || !sameEbayScopes(row.scopes, EBAY_DISCOVERY_SCOPES) ||
        !row.access || !row.refresh || !row.connectedAt || !row.accessExpiresAt || !row.refreshExpiresAt ||
        !(accessRemaining > 0 && accessRemaining >= reserveMs) || !(Date.parse(row.refreshExpiresAt) > now)) {
        throw new VerificationOperatorError("context");
      }
      return { row, access: row.access };
    }
    await existingConnection(150_000);
    const key = env.EBAY_CREDENTIAL_ENCRYPTION_KEY;
    if (!key || key === env.REVERB_CREDENTIAL_ENCRYPTION_KEY || key === env.BETTER_AUTH_SECRET) throw new VerificationOperatorError("configuration");
    const cipher = new EbayTokenCipher(key);
    const source = captureSource(env);
    let sourceBytes: Buffer | undefined, derivativeBytes: Buffer | undefined;
    let claimStarted = false, reserveStarted = false, parentId: string | undefined, childId: string | undefined;

    // Only successful owner-scoped writes yield IDs for accounting. A lost
    // acknowledgement is not evidence that an intent remained unused.
    class ObservedMedia extends DrizzleEbayRealMediaRepository {
      override async snapshot(...args: Parameters<DrizzleEbayRealMediaRepository["snapshot"]>) {
        const current = await super.snapshot(...args);
        if (Object.entries(binding).some(([key, value]) => current[key as keyof RealMediaSnapshot] !== value)) {
          throw new VerificationOperatorError("context");
        }
        return current;
      }
      override async claim(...args: Parameters<DrizzleEbayRealMediaRepository["claim"]>) {
        if (args[0].sessionHash !== plan.sessionHash) throw new VerificationOperatorError("context");
        claimStarted = true;
        const claim = await super.claim(...args);
        parentId = claim.id;
        return claim;
      }
    }
    class ObservedVerification extends DrizzleEbayImageVerificationRepository {
      override async reserveVerification(...args: Parameters<DrizzleEbayImageVerificationRepository["reserveVerification"]>) {
        reserveStarted = true;
        const child = await super.reserveVerification(...args);
        childId = child.id;
        return child;
      }
      override async window(...args: Parameters<DrizzleEbayImageVerificationRepository["window"]>) {
        // Check the reviewed source before the final SQL, never between the
        // combined post-lock authorization and its request.
        if (args[2] === "prepared") checkSource();
        return super.window(...args);
      }
      override async checkIntentContext(...args: Parameters<DrizzleEbayImageVerificationRepository["checkIntentContext"]>) {
        checkSource();
        return super.checkIntentContext(...args);
      }
    }
    const derivative = createPhotoDerivativeService(listings, new DrizzleImageRepository(db), connections, {
      async readPrivateImage(...args) {
        const [selected] = args;
        if (fixtureReadAttempts || selected.pathname !== approvedSource.pathname ||
          selected.size !== approvedSource.size || selected.contentType !== approvedSource.contentType) {
          throw new VerificationOperatorError("context");
        }
        fixtureReadAttempts = 1;
        sourceBytes = await source.readPrivateImage(...args);
        if (realMediaDigest(sourceBytes) !== plan.sourceDigest) throw new VerificationOperatorError("context");
        return sourceBytes;
      },
    }, {
      async transform(...args) {
        const photo = await photoTransformer.transform(...args);
        derivativeBytes = photo.bytes;
        return photo;
      },
    }, config.fingerprint);

    const workflow = createPrimaryFeasibilityWorkflow({
      auth: reader.api, headers: () => reader.headers(cookie),
      repository: new ObservedMedia(db), verification: new ObservedVerification(db),
      evidence: new DrizzleMediaCaptureRepository(db), configHash: () => config.fingerprint, recipe: () => PHOTO_RECIPE,
      async derive(...args) {
        try {
          const photo = await derivative.derive(...args);
          if (photo.sourceDigest !== plan.sourceDigest || photo.derivativeDigest !== plan.derivativeDigest || photo.recipe !== plan.derivativeRecipe) {
            throw new VerificationOperatorError("context");
          }
          checkSource();
          // The workflow now owns and clears the derivative through settlement.
          derivativeBytes = undefined;
          return photo;
        } finally {
          sourceBytes?.fill(0); sourceBytes = undefined;
          derivativeBytes?.fill(0); derivativeBytes = undefined;
        }
      },
      async credential() {
        const { row, access } = await existingConnection();
        return cipher.decrypt(access, JSON.stringify(["ebay-oauth-v1", "access", row.ownerId, "sandbox", row.id, row.configHash, row.sellerId]));
      },
    }, seal);

    const review = await workflow.prepare(binding.listingId, binding.imageId, binding.sellerKey, plan.sourceDigest);
    checkSource();
    if (!await confirmOwner()) throw new VerificationOperatorError("context");
    checkSource();
    await verifySession();
    await assertVerificationJournal(db, plan.database);
    await existingConnection(150_000);
    checkSource();
    const running = workflow.confirm(review, signal);
    operation = running;
    outcome = await running.result;
    await running.settled;
    if ((!claimStarted || parentId) && (!reserveStarted || childId)) {
      try { retained = await readPrimaryFeasibilityAccounting(db, binding.ownerId, parentId, childId); }
      catch { /* Uncertain accounting never reopens a slot. */ }
    }
  } finally {
    if (operation) { operation.cancel(); await operation.settled; }
    try { await pool?.end(); } finally { await reader.close(); }
  }
  const report = primaryFeasibilityReport(outcome, retained, { cancelled: signal.aborted, fixtureReadAttempts });
  return { exitCode: report.feasibility === "match" ? 0 : 1, report };
}
