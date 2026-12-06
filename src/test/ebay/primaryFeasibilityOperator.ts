import { and, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { z } from "zod";
import { assertVerificationJournal } from "../../../scripts/image-verification-context";
import { ownerIdSchema } from "../../application/owner";
import { mediaHash, mediaId, realMediaDigest, type RealMediaSnapshot } from "../../application/ebayRealMedia";
import { IMAGE_VERIFICATION_POLICY } from "../../application/ebayImageVerificationPersistence";
import * as schema from "../../infrastructure/db/schema";
import type { DiagnosticImageDependencies } from "../../infrastructure/ebay/diagnosticImageWorkflow";
import { ORDINARY_RGB_RECIPE } from "../../infrastructure/storage/ordinaryRgbComparison";
import { PHOTO_RECIPE } from "../../infrastructure/storage/photoDerivative/transformPhoto";
import { isOpenDisposableVerificationDatabase } from "../disposableVerificationDatabase";
import { isActiveDiagnosticPrimaryTransport, type diagnosticImageWire } from "../diagnosticImageWire";
import { PRIMARY_FEASIBILITY_MODE, primaryFeasibilityReport, type PrimaryFeasibilityAccounting } from "./primaryFeasibilityReport";
import { createPrimaryOnlyDiagnostic } from "./primaryOnlyDiagnostic";

type Db = NodePgDatabase<typeof schema>;
type Transport = Awaited<ReturnType<typeof diagnosticImageWire>>["primaryTransport"];
const sha = z.string().regex(/^[a-f0-9]{40}$/);
const checkout = z.strictObject({ head: sha, tree: sha, lockfile: mediaHash });
const checkoutEvidence = checkout.extend({ clean: z.literal(true), sourceShadows: z.literal(false) });
const binding = z.strictObject({
  ownerId: ownerIdSchema, listingId: mediaId, imageId: mediaId, listingVersion: z.iso.datetime(),
  connectionId: mediaId, connectionVersion: mediaId, configHash: mediaHash, grantHash: mediaHash,
  sellerKey: mediaHash, sourceVersion: mediaHash, imageOrder: z.literal(0),
});
const pinsSchema = z.strictObject({
  mode: z.literal(PRIMARY_FEASIBILITY_MODE),
  checkout,
  database: z.string().regex(/^marketplace_verification_[a-f0-9]{24}_test$/),
  sessionId: mediaId,
  binding,
  sourceDigest: mediaHash,
  derivativeDigest: mediaHash,
  derivativeRecipe: z.literal(PHOTO_RECIPE),
  comparisonRecipe: z.literal(ORDINARY_RGB_RECIPE),
});
export type PrimaryFeasibilityPins = z.infer<typeof pinsSchema>;

class OfflinePrimaryRefusal extends Error {
  constructor(readonly code: "offline-only" | "review" | "unavailable") {
    super("Offline primary feasibility stopped.");
  }
}
function refuse(code: OfflinePrimaryRefusal["code"]): never { throw new OfflinePrimaryRefusal(code); }

async function readAccounting(db: Db, ownerId: string, parentId: string | undefined, childId: string | undefined): Promise<PrimaryFeasibilityAccounting> {
  if (!parentId) return { postIntent: false, getIntent: false, postStatus: null, retainedGetStatus: null };
  const parent = schema.ebayRealMediaAttempts, child = schema.ebayImageVerifications, capture = schema.ebayMediaCaptures;
  const evidence = schema.ebayImageVerificationOutcomes;
  const [p] = await db.select({ intent: parent.postIntentAt }).from(parent)
    .where(and(eq(parent.id, parentId), eq(parent.ownerId, ownerId)));
  if (!p) return refuse("unavailable");
  const [v] = childId ? await db.select({ intent: child.requestIntentAt, field: child.targetField, contract: child.contractVersion })
    .from(child).where(and(eq(child.id, childId), eq(child.ownerId, ownerId), eq(child.uploadAttemptId, parentId))) : [];
  if (childId && (!v || v.field !== IMAGE_VERIFICATION_POLICY.targetField || v.contract !== IMAGE_VERIFICATION_POLICY.contractVersion)) {
    return refuse("unavailable");
  }
  // Project only the bounded HTTP status, never the retained structural report.
  const statuses = await db.select({ status: sql<number | null>`(${capture.report}->>'status')::integer` }).from(capture)
    .where(eq(capture.attemptId, parentId)).limit(2);
  if (statuses.length > 1) return refuse("unavailable");
  const boundedResponse = JSON.stringify({
    version: "diagnostic-verification-v1", event: "response", reason: "bounded-response", settlement: "settled",
    httpStatus: 200, exceeded: false,
  });
  // A late response can supply accounting evidence, not a new result or
  // permission. Read only existence for this owner, child and spent intent.
  const [observed] = v?.intent && childId ? await db.select({ found: sql`1` }).from(evidence)
    .where(and(eq(evidence.verificationId, childId), eq(evidence.ownerId, ownerId),
      eq(evidence.intentRevision, 1), eq(evidence.protocolConflict, false),
      sql`${evidence.envelope} @> ${boundedResponse}::jsonb
        AND (${evidence.envelope}->>'bytes')::integer > 0
        AND ${evidence.envelope}->>'mime' IN ('image/png', 'image/jpeg')`)).limit(1) : [];
  return { postIntent: !!p.intent, getIntent: !!v?.intent, postStatus: statuses[0]?.status ?? null,
    retainedGetStatus: observed ? 200 : null };
}

/** Offline-only wiring. The checkout reader supplies synthetic evidence, not an
 * executable Git verifier. There is no CLI, environment reader or live adapter. */
export function createPrimaryFeasibilityOperator(db: Db, deps: DiagnosticImageDependencies, transport: Transport,
  readFixtureCheckout: () => unknown) {
  function offline() {
    if (process.env.NODE_ENV !== "test" || process.env.VERCEL ||
      !isOpenDisposableVerificationDatabase(db) || !isActiveDiagnosticPrimaryTransport(transport)) refuse("offline-only");
  }
  offline();
  let started = false;
  type Prepared = { review: object; confirm(signal?: AbortSignal): Promise<ReturnType<typeof primaryFeasibilityReport>> };
  let prepared: Prepared | undefined;
  return {
    async prepare(input: unknown) {
      if (started) return refuse("review");
      started = true;
      try {
        const p = pinsSchema.parse(input);
        function requireCheckout() {
          offline();
          const observed = checkoutEvidence.parse(readFixtureCheckout());
          if (observed.head !== p.checkout.head || observed.tree !== p.checkout.tree || observed.lockfile !== p.checkout.lockfile) refuse("review");
        }
        function requireBinding(value: RealMediaSnapshot) {
          if (!value.mediaGrant || Object.entries(p.binding).some(([key, expected]) => value[key as keyof typeof p.binding] !== expected)) {
            refuse("review");
          }
        }
        async function pinnedHeaders() {
          const headers = new Headers(await deps.headers());
          const session = await deps.auth.getSession({ method: "GET", headers,
            query: { disableRefresh: true, disableCookieCache: true }, returnHeaders: true });
          if (session.headers.has("set-cookie") || session.response?.user.id !== p.binding.ownerId ||
            session.response.session.userId !== p.binding.ownerId || session.response.session.id !== p.sessionId ||
            session.response.session.expiresAt.getTime() <= Date.now()) refuse("review");
          return headers;
        }
        let parentId: string | undefined, childId: string | undefined;
        let claimStarted = false, reserveStarted = false;
        const repo = deps.repository, verifier = deps.verification;
        requireCheckout();
        await assertVerificationJournal(db, p.database);
        const workflow = await createPrimaryOnlyDiagnostic(db, {
          ...deps,
          headers: pinnedHeaders,
          recipe() { requireCheckout(); return deps.recipe(); },
          async derive(...args) {
            const photo = await deps.derive(...args);
            if (photo.sourceDigest !== p.sourceDigest || photo.derivativeDigest !== p.derivativeDigest ||
              photo.recipe !== p.derivativeRecipe || !Buffer.isBuffer(photo.bytes) ||
              realMediaDigest(photo.bytes) !== p.derivativeDigest) {
              if (Buffer.isBuffer(photo.bytes)) photo.bytes.fill(0);
              return refuse("review");
            }
            return photo;
          },
          repository: {
            async snapshot(...args) { const s = await repo.snapshot(...args); requireBinding(s); return s; },
            async claim(...args) { claimStarted = true; const c = await repo.claim(...args); parentId = c.id; return c; },
            fence: repo.fence.bind(repo), beforeSend: repo.beforeSend.bind(repo), notSent: repo.notSent.bind(repo),
            async acknowledge() { return refuse("offline-only"); },
          },
          verification: {
            async reserveVerification(...args) {
              reserveStarted = true;
              const ref = await verifier.reserveVerification(...args); childId = ref.id; return ref;
            },
            recordRequestIntent: verifier.recordRequestIntent.bind(verifier), checkIntentContext: verifier.checkIntentContext.bind(verifier),
            window: verifier.window.bind(verifier), closePrepared: verifier.closePrepared.bind(verifier),
            recordOutcome: verifier.recordOutcome.bind(verifier), status: verifier.status.bind(verifier),
          },
        }, transport);
        const { ownerId, listingId, imageId, sellerKey } = p.binding;
        if (deps.recipe() !== p.derivativeRecipe) return refuse("review");
        const internal = await workflow.prepare(listingId, imageId, sellerKey, p.sourceDigest);
        const review = Object.freeze({ mode: PRIMARY_FEASIBILITY_MODE, diagnosticOnly: true, associated: false });
        prepared = { review, async confirm(signal) {
          requireCheckout();
          await assertVerificationJournal(db, p.database);
          await pinnedHeaders();
          const current = await repo.snapshot(ownerId, listingId, imageId);
          requireBinding(current);
          const access = Date.parse(current.accessExpiresAt ?? "");
          if (!Number.isFinite(access) || access < Date.now() + 150_000 || deps.recipe() !== p.derivativeRecipe) refuse("review");
          requireCheckout();
          signal?.throwIfAborted();
          const operation = workflow.confirm(internal, signal);
          const result = await operation.result.finally(() => operation.settled);
          let accounting: PrimaryFeasibilityAccounting | null = null;
          // If a mutating call lost its acknowledgement, do not infer an
          // unused slot from a missing local ID.
          if ((!claimStarted || parentId) && (!reserveStarted || childId)) {
            try { accounting = await readAccounting(db, ownerId, parentId, childId); }
            catch { /* Unknown, not permission to retry. */ }
          }
          return primaryFeasibilityReport(result, accounting);
        } };
        return review;
      } catch { return refuse("review"); }
    },
    async confirm(review: unknown, signal?: AbortSignal) {
      if (!prepared || review !== prepared.review) return refuse("review");
      const current = prepared;
      prepared = undefined; // Single use before any asynchronous prerequisite.
      try { return await current.confirm(signal); }
      catch { return refuse("unavailable"); }
    },
  };
}
