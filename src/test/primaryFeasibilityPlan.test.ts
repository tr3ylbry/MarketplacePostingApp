// @vitest-environment node
import { chmod, mkdtemp, rm, stat, symlink, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { tmpdir } from "node:os";
import { imageVerificationOptions } from "../../scripts/image-verification-options";
import { assertPrimaryLaunchEnvironment, readPrimaryExecutionPlan } from "../../scripts/primary-feasibility-plan";
import { realMediaDigest } from "../application/ebayRealMedia";

const sha = "a".repeat(64);
const pin = { mode: "primary-feasibility-manual-v1", requestCeiling: 2, fixtureReadCeiling: 1,
  checkout: { head: "a".repeat(40), tree: "b".repeat(40), lockfile: sha }, database: "synthetic_test",
  sessionHash: sha,
  binding: { ownerId: "owner", listingId: "listing", imageId: "image", listingVersion: "2026-12-01T00:00:00.000Z", connectionId: "connection",
    connectionVersion: "version", configHash: sha, grantHash: sha, sellerKey: sha, sourceVersion: sha, imageOrder: 0 },
  sourceDigest: sha, derivativeDigest: sha, derivativeRecipe: "generated-test", comparisonRecipe: "ordinary-test" };
const json = JSON.stringify(pin);
const args = ["--approve-primary-one-post-one-get", "--approval-bundle", "/private/tmp/synthetic-plan", "--bundle-sha256", sha];
let directory: string;
beforeEach(async () => { directory = await mkdtemp(join(tmpdir(), "marketplace-primary-plan-test-")); });
afterEach(async () => { await rm(directory, { recursive: true, force: true }); });

it("accepts only the fixed mode and the exact immutable bundle pins", async () => {
  expect(imageVerificationOptions(args)).toEqual({ mode: "approve-primary-one-post-one-get", bundle: args[2], seal: sha });
  const path = join(directory, "manifest");
  await writeFile(path, json, { mode: 0o600 });
  const plan = readPrimaryExecutionPlan(path, realMediaDigest(json));
  expect(plan).toEqual(pin);
  expect([plan, plan.checkout, plan.binding].every(Object.isFrozen)).toBe(true);
});

it.each([
  ["--approval-bundle", "/private/tmp/other"],
  ["--reviewed-head", "a".repeat(40)],
  ["--approve-one-post-one-get"],
  ["--image-url", "https://synthetic.invalid/no"],
  ["--comparison-recipe", "other"],
])("rejects an extra or overriding flag starting with %s", (...extra) => {
  expect(() => imageVerificationOptions([...args, ...extra])).toThrow();
});

it.each([
  ["duplicate key", json.slice(0, -1) + ',"requestCeiling":2}'],
  ["unknown private data", JSON.stringify({ ...pin, cookie: "synthetic-not-allowed" })],
  ["wrong ceiling", JSON.stringify({ ...pin, requestCeiling: 3 })],
  ["oversized", json.padEnd(4097, " ")],
  ["truncated", json.slice(0, -1)],
])("refuses %s even with its exact seal", async (_name, contents) => {
  const path = join(directory, "manifest");
  await writeFile(path, contents, { mode: 0o600 });
  expect(() => readPrimaryExecutionPlan(path, realMediaDigest(contents))).toThrow("Sealed primary plan refused");
});

it("refuses a symlink and group-readable bundle without accepting their contents", async () => {
  const path = join(directory, "manifest"), link = join(directory, "link");
  await writeFile(path, json, { mode: 0o600 });
  // A private process umask would strip the group read bit on creation.
  await chmod(path, 0o640);
  expect((await stat(path)).mode & 0o777).toBe(0o640);
  expect(() => readPrimaryExecutionPlan(path, realMediaDigest(json))).toThrow();
  await chmod(path, 0o600);
  await symlink(path, link);
  expect(() => readPrimaryExecutionPlan(link, realMediaDigest(json))).toThrow();
  expect(readPrimaryExecutionPlan(path, realMediaDigest(json))).toEqual(pin);
});

it.each(["VERCEL", "MARKETPLACE_TEST_BUILD", "HTTP_PROXY", "NODE_EXTRA_CA_CERTS", "GIT_DIR", "TSX_TSCONFIG_PATH"])(
  "rejects the %s launch override", key => {
    expect(() => assertPrimaryLaunchEnvironment({ NODE_ENV: "development", [key]: "synthetic" })).toThrow();
    expect(() => assertPrimaryLaunchEnvironment({ NODE_ENV: "development" })).not.toThrow();
  },
);
