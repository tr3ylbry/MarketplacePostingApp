// @vitest-environment node
import { assertOfflineGuards } from "../../test/offlinePrototypeGuards";
import { randomUUID } from "node:crypto";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "../db/schema";
import { realMediaDigest } from "../../application/ebayRealMedia";
import { solidPng } from "../../test/photoPrivacyFixtures";
import { fakeAdmissionFact, fakeUsableMediaFixture, FAKE_PRIMARY, FAKE_MAXIMUM } from "../../test/fakeUsableMediaFixture";
import { ORDINARY_RGB_RECIPE } from "../storage/ordinaryRgbComparison";
import { generateVerificationFixture } from "../storage/verificationFixture";
import { createFakeOrdinaryMediaAssessment, createFakeUsableMediaAssessment, FAKE_ORDINARY_ADMISSION_CONSUMER,
  FAKE_ORDINARY_ADMISSION_IDENTITY, type FakeOrdinaryAdmissionSnapshot } from "./fakeUsableMediaAdmission";
import { admitRealMediaEvidence } from "./realMediaEvidence";

vi.mock("server-only", () => ({}));
vi.mock("./ebayClient", () => { throw Error("Provider construction forbidden."); });
vi.mock("./tokenCipher", () => { throw Error("Credential construction forbidden."); });
const db = { execute: vi.fn(async () => ({ rows: [{ name: "marketplace_real_media_" + "a".repeat(24) + "_test" }] })) } as unknown as
  Pick<NodePgDatabase<typeof schema>, "execute">;
let photo: Buffer, other: Buffer;
beforeAll(async () => { photo = await solidPng(640, 480); other = await solidPng(480, 640); });
afterAll(() => { photo?.fill(0); other?.fill(0); });

async function setup() {
  const fixture = fakeUsableMediaFixture(photo, "imageUrl");
  const snapshot: FakeOrdinaryAdmissionSnapshot = { ...fixture.snapshot,
    consumer: FAKE_ORDINARY_ADMISSION_CONSUMER, identityPolicy: FAKE_ORDINARY_ADMISSION_IDENTITY,
    comparisonRecipe: ORDINARY_RGB_RECIPE, derivativeMime: "image/png", authorizationUntil: new Date(Date.now() + 20_000).toISOString(),
  };
  fixture.observation.response.rawHeaders = ["Content-Type", "application/json"]; // No API identity is inferred.
  const deps = { ...fixture.deps, snapshot: vi.fn(async () => ({ ...snapshot })), observation: vi.fn(fixture.deps.observation) };
  const service = await createFakeOrdinaryMediaAssessment(db, deps);
  const complete = async () => service.assess(await service.produce());
  return { ...fixture, snapshot, deps, service, complete };
}

it("guards every external and private I/O path", assertOfflineGuards);

it("compares an ordinary primary image without markers or a resource ID and keeps eligibility simulation-only", async () => {
  const h = await setup(), result = await h.complete();
  expect(result.summary).toMatchObject({ outcome: "eligible-for-fake-association", simulation: true, realAdmission: false,
    associated: false, canStage: false, canDelete: false, currentAssociation: "not-created",
    evidence: { provenance: "passed", resourceIdentity: "not-run", urlEligibility: "passed", imageValidation: "passed" },
  });
  expect(h.deps.observation).toHaveBeenCalledTimes(1);
  expect(JSON.stringify(result)).not.toMatch(/eps-contract|opaque=|test_visual_|imageUrl|derivativeDigest/);
  expect(() => admitRealMediaEvidence(result.evidence)).toThrow();
  await expect(h.service.produce()).rejects.toThrow();
});

it.each(["missing-primary", "maximum", "changed-query", "real-looking", "wrong-content", "wrong-derivative-mime", "caller-flag"])(
  "refuses %s without a target fallback or a caller verdict",
  async kind => {
    const h = await setup();
    if (kind === "missing-primary") h.setBody({ imageUrl: undefined });
    if (kind === "maximum") h.observation.image.target = FAKE_MAXIMUM;
    if (kind === "changed-query") h.observation.image.target = FAKE_PRIMARY.replace("%2f", "/");
    if (kind === "real-looking") { h.setBody({ imageUrl: "https://images.invalid.test/alternate.png" }); h.observation.image.target = "https://images.invalid.test/alternate.png"; }
    if (kind === "wrong-content") { h.observation.reference = other; h.observation.image.bytes = other; }
    if (kind === "wrong-derivative-mime") h.snapshot.derivativeMime = "image/jpeg";
    if (kind === "caller-flag") Object.assign(h.observation, { validated: true });
    const result = await h.complete();
    expect(result.summary.outcome).toBe("refused");
    expect(result.summary.evidence.imageValidation).not.toBe("passed");
    expect(h.deps.observation).toHaveBeenCalledTimes(1);
  },
);

it("does not accept a generated-profile proof in the ordinary factory, or treat a copy as proof", async () => {
  const h = await setup(), otherFactory = await setup();
  const generated = await generateVerificationFixture();
  const legacy = await createFakeUsableMediaAssessment(db, fakeUsableMediaFixture(generated.bytes).deps, "maxDimensionImageUrl");
  const ordinaryProof = await h.service.produce(), legacyProof = await legacy.produce();
  for (const proof of [{ ...ordinaryProof }, legacyProof, { verdict: "match", recipe: ORDINARY_RGB_RECIPE }]) {
    expect((await h.service.assess(proof)).summary.reasons).toEqual(["invalid-proof"]);
  }
  expect((await otherFactory.service.assess(ordinaryProof)).summary.reasons).toEqual(["invalid-proof"]);
  expect((await legacy.assess(ordinaryProof)).summary.reasons).toEqual(["invalid-proof"]);
  expect((await legacy.assess(legacyProof)).summary.outcome).toBe("eligible-for-fake-association");
  expect((await h.service.assess(ordinaryProof)).summary.outcome).toBe("eligible-for-fake-association");
  expect((await h.service.assess(ordinaryProof)).summary.reasons).toEqual(["invalid-proof"]);
});

it.each(["owner", "session", "version", "content", "consumer", "field", "recipe", "identity", "original-deadline"])(
  "rechecks %s after proof production without promoting revoked eligibility",
  async kind => {
    const h = await setup(), proof = await h.service.produce();
    if (kind === "owner") h.actor.ownerId = randomUUID();
    if (kind === "session") h.actor.id = randomUUID();
    if (kind === "version") h.snapshot.connectionVersion = randomUUID();
    if (kind === "content") h.snapshot.sourceDigest = realMediaDigest("changed generated source");
    if (kind === "consumer") h.snapshot.consumer = "fake-other-consumer";
    if (kind === "field") h.snapshot.targetField = "maxDimensionImageUrl";
    if (kind === "recipe") h.snapshot.comparisonRecipe = "different-recipe";
    if (kind === "identity") h.snapshot.identityPolicy = "different-identity";
    if (kind === "original-deadline") h.advance(21_000);
    expect((await h.service.assess(proof)).summary.outcome).toBe("refused");
    expect(h.deps.observation).toHaveBeenCalledTimes(1);
  },
);

it.each(["missing", "historical", "late", "capture-only"])("refuses %s parent authorization before observing", async kind => {
  const h = await setup();
  if (kind === "missing") delete (h.snapshot as Partial<FakeOrdinaryAdmissionSnapshot>).authorizationUntil;
  if (kind === "historical") h.snapshot.authorizationUntil = new Date(Date.now() - 1).toISOString();
  if (kind === "late") h.snapshot.authorizationUntil = new Date(Date.now() + 31_000).toISOString();
  if (kind === "capture-only") h.snapshot.operation = "capture-only";
  await expect(h.service.produce()).rejects.toThrow();
  expect(h.deps.observation).not.toHaveBeenCalled();
});

it("requires expiry headroom and keeps failed production consumed", async () => {
  const h = await setup();
  h.setBody({ expirationDate: new Date(Date.now() + 55_000).toISOString() });
  expect((await h.complete()).summary).toMatchObject({ outcome: "refused", reasons: ["expired"], evidence: { imageValidation: "not-run" } });
  await expect(h.service.produce()).rejects.toThrow();
  expect(h.deps.observation).toHaveBeenCalledTimes(1);
});

it("refuses when the original deadline expires during the final context read", async () => {
  const h = await setup(), proof = await h.service.produce();
  h.deps.snapshot.mockImplementationOnce(async () => {
    await Promise.resolve();
    h.advance(21_000);
    return { ...h.snapshot };
  });
  expect((await h.service.assess(proof)).summary.outcome).toBe("refused");
  expect((await h.service.assess(proof)).summary.reasons).toEqual(["invalid-proof"]);
  expect(h.deps.observation).toHaveBeenCalledTimes(1);
});

it("keeps the observed bytes across the next blocking context read", async () => {
  const h = await setup();
  const malformed = Buffer.alloc(photo.length);
  h.observation.image.bytes = malformed;
  h.deps.snapshot.mockImplementationOnce(async () => ({ ...h.snapshot })).mockImplementationOnce(async () => {
    photo.copy(malformed);
    return { ...h.snapshot };
  });
  expect((await h.complete()).summary).toMatchObject({ outcome: "refused", evidence: { imageValidation: "failed" } });
  expect(malformed.equals(photo)).toBe(true); // The producer only clears its copies.
});

it("cannot turn a failed comparison into eligibility by acknowledging a validation claim", async () => {
  const h = await setup();
  h.observation.image.bytes = other;
  const result = await h.complete();
  expect(result.summary).toMatchObject({ outcome: "refused", evidence: { imageValidation: "failed" } });
  const acknowledgement = await h.service.acknowledge(result.evidence, fakeAdmissionFact("validation"));
  expect(acknowledgement).toMatchObject({ accepted: true, summary: { outcome: "refused", associated: false, evidence: { imageValidation: "failed" } } });
  expect(h.deps.observation).toHaveBeenCalledTimes(1);
});
