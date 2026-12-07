import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import { RealMediaError } from "../../application/ebayRealMedia";
import type * as schema from "../../infrastructure/db/schema";
import { createSyntheticPrimaryDiagnosticWorkflow, type DiagnosticImageDependencies } from "../../infrastructure/ebay/diagnosticImageWorkflow";
import type { diagnosticImageWire } from "../diagnosticImageWire";

import { strictPrimaryComparison } from "../../infrastructure/storage/primaryRgbDiagnosticComparison";

/** Fixed fixture composition. No default transport or runtime entry point. */
export async function createPrimaryOnlyDiagnostic(db: Pick<NodePgDatabase<typeof schema>, "execute">,
  deps: DiagnosticImageDependencies, transport: Awaited<ReturnType<typeof diagnosticImageWire>>["primaryTransport"]) {
  if (process.env.NODE_ENV !== "test" || process.env.VERCEL) throw new RealMediaError("contract");
  const identity = await db.execute(sql`SELECT current_database() AS name`);
  if (!/^marketplace_verification_[a-f0-9]{24}_test$/.test(String(identity.rows[0]?.name))) throw new RealMediaError("contract");
  return createSyntheticPrimaryDiagnosticWorkflow(deps, transport, strictPrimaryComparison);
}
