import "server-only";
import { z } from "zod";
import { DNS_DIAGNOSTIC_PHASES, DNS_DIAGNOSTIC_REASONS, DNS_NATIVE_CODES } from "../src/infrastructure/ebay/imageDownloadDiagnostics";
import { IMAGE_DOWNLOAD_BODY_LIMIT } from "../src/infrastructure/ebay/imageDownloadPolicy";
import { ORDINARY_RGB_RECIPE } from "../src/infrastructure/storage/ordinaryRgbComparison";

export const PRIMARY_FEASIBILITY_MODE = "primary-feasibility-offline-v1";
export const MANUAL_PRIMARY_FEASIBILITY_MODE = "primary-feasibility-manual-v1";

const settlement = z.enum(["settled", "unsettled"]);
const dns = z.strictObject({
  phase: z.enum(DNS_DIAGNOSTIC_PHASES),
  reason: z.enum(DNS_DIAGNOSTIC_REASONS),
  nativeCode: z.enum(DNS_NATIVE_CODES).nullable(),
});
const transport = z.strictObject({
  outcome: z.enum(["retrieved", "refused"]),
  reason: z.enum(["retrieved", "policy", "context", "clock", "deadline", "cancelled", "busy", "dns", "address", "tls", "peer", "headers", "status", "body", "transport"]),
  bytes: z.number().int().min(0).max(IMAGE_DOWNLOAD_BODY_LIMIT),
  mime: z.enum(["image/png", "image/jpeg"]).nullable(),
  exceeded: z.boolean(),
  unverified: z.literal(true),
  associated: z.literal(false),
  settlement,
  dns: dns.optional(),
}).refine(d => {
  if (d.outcome === "retrieved") return d.reason === "retrieved" && d.bytes > 0 && d.mime !== null && !d.exceeded && !d.dns;
  return d.reason !== "retrieved" && (!d.dns || (["dns", "deadline", "cancelled"].includes(d.reason) &&
    (d.dns.reason === "native-error" || d.dns.nativeCode === null)));
});

const dimensions = z.strictObject({
  width: z.number().int().min(0).max(0xffffffff),
  height: z.number().int().min(0).max(0xffffffff),
});
const visual = z.strictObject({
  recipe: z.literal(ORDINARY_RGB_RECIPE),
  verdict: z.enum(["match", "refused", "inconclusive"]),
  reason: z.enum(["matched", "reference", "unsupported", "geometry", "decode", "pixels", "cancelled", "deadline", "context", "busy"]),
  encodedDimensions: dimensions.nullable(),
  settlement,
  associated: z.literal(false),
}).refine(v => v.verdict === "match"
  ? v.reason === "matched" && v.settlement === "settled" && v.encodedDimensions?.width === 500 && v.encodedDimensions.height === 600
  : v.reason !== "matched" && (v.verdict !== "inconclusive" || v.reason !== "pixels"));

const outcome = z.strictObject({
  state: z.enum(["unknown", "not-sent"]),
  associated: z.literal(false),
  retrieved: z.boolean(),
  diagnostic: transport.nullable(),
  visual: visual.nullable(),
  acknowledgement: z.enum(["not-attempted", "recorded", "overflow", "uncertain"]),
  settlement,
  reason: z.enum(["completed", "cancelled", "deadline", "busy", "unavailable"]),
}).refine(o => o.retrieved === (o.diagnostic?.outcome === "retrieved") && (o.visual === null || o.retrieved));

const accounting = z.strictObject({
  postIntent: z.boolean(),
  getIntent: z.boolean(),
  postStatus: z.number().int().min(100).max(599).nullable(),
  retainedGetStatus: z.literal(200).nullable(),
}).refine(a => (a.postStatus === null || a.postIntent) && (!a.getIntent || (a.postIntent && a.postStatus === 201)) &&
  (a.retainedGetStatus === null || a.getIntent));

export type PrimaryFeasibilityAccounting = z.infer<typeof accounting>;

// Call only after the owning workflow has actually settled. A diagnostic
// decision, even a match, is neither a proof nor a usable-media receipt.
export function primaryFeasibilityReport(result: unknown, retained: unknown,
  manual?: { cancelled: boolean; fixtureReadAttempts: 0 | 1 }) {
  const o = outcome.parse(result);
  const parsed = accounting.safeParse(retained);
  const facts = parsed.success && (!o.retrieved || parsed.data.getIntent) &&
    (o.state !== "not-sent" || !parsed.data.postIntent) &&
    (parsed.data.retainedGetStatus === null || o.diagnostic?.outcome !== "refused" ||
      (o.diagnostic.settlement === "unsettled" && ["cancelled", "deadline"].includes(o.diagnostic.reason))) ? parsed.data : null;
  const reason = manual?.cancelled && o.reason === "completed" ? "cancelled" : o.reason;
  // A signal can also arrive after native settlement, during the accounting
  // read. In neither case may a cancelled operator publish a match.
  const check = o.visual?.verdict === "match" && (reason === "cancelled" || reason === "deadline")
    ? { ...o.visual, verdict: "inconclusive" as const, reason } : o.visual;
  const matched = facts?.postIntent === true && facts.getIntent && facts.postStatus === 201 && o.retrieved &&
    reason === "completed" && o.settlement === "settled" && o.diagnostic?.settlement === "settled" && o.state === "unknown" &&
    o.acknowledgement === "recorded" && check?.verdict === "match";
  return {
    mode: manual ? MANUAL_PRIMARY_FEASIBILITY_MODE : PRIMARY_FEASIBILITY_MODE,
    target: "imageUrl",
    feasibility: matched ? "match" : "not-accepted",
    state: o.state,
    associated: false,
    reason,
    acknowledgement: o.acknowledgement,
    resultSettlement: o.settlement,
    operationSettled: true,
    transport: o.diagnostic,
    comparison: check === null ? null : {
      recipe: check.recipe,
      verdict: check.verdict,
      reason: check.reason,
      dimensions: check.encodedDimensions,
      dimensionEvidence: check.encodedDimensions ? "encoded-header" : null,
      fullRgbDecode: check.verdict === "match" || check.reason === "pixels" ? "confirmed" : "not-confirmed",
      settlement: check.settlement,
    },
    requests: {
      ceiling: 2,
      postIntent: facts?.postIntent ?? null,
      getIntent: facts?.getIntent ?? null,
      postStatus: facts?.postStatus ?? null,
      boundedGetStatus: o.retrieved ? 200 : facts?.retainedGetStatus ?? null,
      accounting: facts ? "recorded" : "unknown",
    },
    cleanup: "not-run",
    ...(manual ? { fixtureReadAttempts: manual.fixtureReadAttempts, remoteErasureProven: false } : {}),
  } as const;
}
