import { ORDINARY_RGB_RECIPE } from "../../infrastructure/storage/ordinaryRgbComparison";
import { primaryFeasibilityReport } from "./primaryFeasibilityReport";

vi.mock("server-only", () => ({}));

const facts = { postIntent: true, getIntent: true, postStatus: 201, retainedGetStatus: null };
const match = () => ({
  state: "unknown", associated: false, retrieved: true, acknowledgement: "recorded", reason: "completed", settlement: "settled",
  diagnostic: { outcome: "retrieved", reason: "retrieved", bytes: 4096, mime: "image/png", exceeded: false,
    unverified: true, associated: false, settlement: "settled" },
  visual: { recipe: ORDINARY_RGB_RECIPE, verdict: "match", reason: "matched", settlement: "settled", associated: false,
    encodedDimensions: { width: 500, height: 600 } },
});

it("reports one settled match without granting admission or inferring decoded dimensions from a header", () => {
  expect(primaryFeasibilityReport(match(), facts)).toMatchObject({
    feasibility: "match", associated: false, state: "unknown",
    comparison: { dimensionEvidence: "encoded-header", fullRgbDecode: "confirmed" },
    requests: { postIntent: true, getIntent: true, postStatus: 201, boundedGetStatus: 200 },
  });
});

it.each([
  null,
  { ...facts, getIntent: false },
  { ...facts, postIntent: false },
  { ...facts, postStatus: 500 },
  { ...facts, retainedGetStatus: 404 },
  { ...facts, url: "not safe to disclose" },
])("does not claim usable accounting or acceptance for invalid intent facts", candidate => {
  expect(primaryFeasibilityReport(match(), candidate)).toMatchObject({
    feasibility: "not-accepted", requests: { accounting: "unknown", postIntent: null, getIntent: null, boundedGetStatus: 200 },
  });
});

it("reports retained HTTP 200 without manufacturing a transport result or accepting a cancellation", () => {
  const cancelled = {
    ...match(), reason: "cancelled", retrieved: false, diagnostic: null, visual: null, settlement: "unsettled",
  };
  expect(primaryFeasibilityReport(cancelled, { ...facts, retainedGetStatus: 200 })).toMatchObject({
    feasibility: "not-accepted", reason: "cancelled", operationSettled: true, resultSettlement: "unsettled",
    transport: null, comparison: null,
    requests: { accounting: "recorded", getIntent: true, boundedGetStatus: 200 },
  });
  expect(primaryFeasibilityReport(cancelled, { ...facts, getIntent: false, retainedGetStatus: 200 })).toMatchObject({
    requests: { accounting: "unknown", getIntent: null, boundedGetStatus: null },
  });
});

it.each([
  { acknowledgement: "uncertain" },
  { state: "not-sent" },
  { settlement: "unsettled" },
  { reason: "deadline" },
])("does not claim feasibility without completed context, settlement and acknowledgement", patch => {
  expect(primaryFeasibilityReport({ ...match(), ...patch }, facts).feasibility).toBe("not-accepted");
});

it.each([
  () => ({ ...match(), url: "private" }),
  () => ({ ...match(), retrieved: false }),
  () => ({ ...match(), visual: { ...match().visual, bytes: ["private"] } }),
  () => ({ ...match(), visual: { ...match().visual, recipe: ORDINARY_RGB_RECIPE + ";caller-supplied" } }),
  () => ({ ...match(), visual: { ...match().visual, encodedDimensions: { width: 334, height: 400 } } }),
  () => ({ ...match(), visual: { ...match().visual, verdict: "inconclusive", reason: "pixels" } }),
  () => ({ ...match(), diagnostic: { ...match().diagnostic, bytes: 1_048_577 } }),
  () => ({ ...match(), diagnostic: { ...match().diagnostic, dns: { reason: "native-error", phase: "connect", nativeCode: "EPERM" } } }),
])("refuses extra, unbounded or contradictory report material", invalid => {
  expect(() => primaryFeasibilityReport(invalid(), facts)).toThrow();
});

it("retains only allowlisted DNS categories and no observed HTTP status after DNS refusal", () => {
  const input = {
    ...match(), retrieved: false, visual: null,
    diagnostic: { ...match().diagnostic, outcome: "refused", reason: "dns", bytes: 0, mime: null,
      dns: { phase: "parse", reason: "missing-terminal-soa", nativeCode: null } },
  };
  const report = primaryFeasibilityReport(input, facts);
  expect(report).toMatchObject({ feasibility: "not-accepted", comparison: null,
    transport: { dns: { phase: "parse", reason: "missing-terminal-soa", nativeCode: null } },
    requests: { getIntent: true, boundedGetStatus: null, accounting: "recorded" } });
  expect(primaryFeasibilityReport(input, { ...facts, retainedGetStatus: 200 })).toMatchObject({
    requests: { getIntent: null, boundedGetStatus: null, accounting: "unknown" },
  });
  expect(() => primaryFeasibilityReport({
    ...input, diagnostic: { ...input.diagnostic, dns: { ...input.diagnostic.dns, packet: "private" } },
  }, facts)).toThrow();
});
