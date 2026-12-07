import "server-only";
import { and, eq, sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { IMAGE_VERIFICATION_POLICY } from "../src/application/ebayImageVerificationPersistence";
import * as schema from "../src/infrastructure/db/schema";
import type { PrimaryFeasibilityAccounting } from "./primary-feasibility-report";
import { VerificationOperatorError } from "./image-verification-context";

type Db = NodePgDatabase<typeof schema>;
export async function readPrimaryFeasibilityAccounting(db: Db, ownerId: string, parentId: string | undefined, childId: string | undefined): Promise<PrimaryFeasibilityAccounting> {
  if (!parentId) return { postIntent: false, getIntent: false, postStatus: null, retainedGetStatus: null };
  const parent = schema.ebayRealMediaAttempts, child = schema.ebayImageVerifications, capture = schema.ebayMediaCaptures;
  const evidence = schema.ebayImageVerificationOutcomes;
  const [p] = await db.select({ intent: parent.postIntentAt }).from(parent)
    .where(and(eq(parent.id, parentId), eq(parent.ownerId, ownerId), eq(parent.operation, "capture-only")));
  if (!p) throw new VerificationOperatorError("unavailable");
  const [v] = childId ? await db.select({ intent: child.requestIntentAt, field: child.targetField, contract: child.contractVersion })
    .from(child).where(and(eq(child.id, childId), eq(child.ownerId, ownerId), eq(child.uploadAttemptId, parentId))) : [];
  if (childId && (!v || v.field !== IMAGE_VERIFICATION_POLICY.targetField || v.contract !== IMAGE_VERIFICATION_POLICY.contractVersion)) {
    throw new VerificationOperatorError("unavailable");
  }
  // Project only the bounded HTTP status, never the retained structural report.
  const statuses = await db.select({ status: sql<number | null>`(${capture.report}->>'status')::integer` }).from(capture)
    .where(eq(capture.attemptId, parentId)).limit(2);
  if (statuses.length > 1) throw new VerificationOperatorError("unavailable");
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
