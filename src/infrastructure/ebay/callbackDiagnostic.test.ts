// @vitest-environment node
import { chmodSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, realpathSync, rmSync, statSync, symlinkSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EBAY_DISCOVERY_SCOPES, EBAY_OAUTH_STATE_SECONDS } from "../../application/ebayConnection";
import { BOUND_CALLBACK_EVENTS, UNBOUND_CALLBACK_EVENTS } from "../../application/ebayCallbackObservation";
import { armEbayCallbackDiagnostic, canArmBrowserReauthorization, openEbayCallbackObservation } from "./callbackDiagnostic";

const started = Date.parse("2026-01-01T01:02:03Z"), end = started + EBAY_OAUTH_STATE_SECONDS * 1000;
const seller = "c".repeat(64), expiresAt = new Date(end).toISOString();
const verified = { sellerId: seller, expiresAt, scopes: EBAY_DISCOVERY_SCOPES };
let dir: string, env: NodeJS.ProcessEnv;
beforeEach(() => {
  dir = mkdtempSync(join(realpathSync(tmpdir()), "callback-observe-unit-"));
  env = {
    NODE_ENV: "development", STAGE9B_CALLBACK_DIAGNOSTIC_DIR: dir, STAGE9B_PREFLIGHT_HTTPS_LAUNCH: "1",
    BETTER_AUTH_URL: "https://127.0.0.1:3000", EBAY_ENVIRONMENT: "sandbox",
    DATABASE_URL: "postgresql://synthetic@127.0.0.1/never_opened_test", STAGE9B_PREFLIGHT_SELLER_KEY: seller,
  };
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));
const atStart = () => started;
const arm = (settings = env, pin = seller, expiry = expiresAt) => armEbayCallbackDiagnostic(settings, pin, expiry, atStart);
const open = (settings = env, now = atStart) => openEbayCallbackObservation(settings, now);

it("arms observation only for the pinned consent-only browser activation and a fresh private directory", () => {
  const active={...env,LOCAL_IMAGE_OPERATOR_ID:"synthetic",LOCAL_IMAGE_OPERATOR_MODE:"reauthorization-only",STAGE9B_REAUTHORIZATION_ACTIVATION_ID:"synthetic"};
  expect(canArmBrowserReauthorization({...active,LOCAL_IMAGE_OPERATOR_MODE:"image-diagnostic"})).toBe(false);
  expect(canArmBrowserReauthorization({...active,STAGE9B_REAUTHORIZATION_ACTIVATION_ID:"different"})).toBe(false);
  expect(canArmBrowserReauthorization(active)).toBe(true);
  expect(arm(active)).toBe(true);
  expect(canArmBrowserReauthorization(active)).toBe(false);
  expect(arm(active)).toBe(false);
  expect(open(active)).toBeDefined();
});
it("is default-off and neither opens nor arms for a foreign or overriding database target", () => {
  expect(arm({ ...env, STAGE9B_CALLBACK_DIAGNOSTIC_DIR: undefined })).toBe(false);
  expect(open({ ...env, STAGE9B_CALLBACK_DIAGNOSTIC_DIR: undefined })).toBeUndefined();
  for (const target of ["postgresql://synthetic@localhost/never_opened_test", "postgresql://synthetic@127.0.0.1/never_opened_test?host=foreign.invalid"]) {
    expect(arm({ ...env, DATABASE_URL: target })).toBe(false);
  }
  for (const settings of [{ VERCEL: "1" }, { MARKETPLACE_TEST_BUILD: "1" }, { LOCAL_IMAGE_OPERATOR_ID: "fixture-only" },
    { NODE_ENV: "production" }, { BETTER_AUTH_URL: "http://127.0.0.1:3000" }, { EBAY_ENVIRONMENT: "production" }] satisfies Partial<NodeJS.ProcessEnv>[]) {
    expect(arm({ ...env, ...settings })).toBe(false);
  }
  expect(arm()).toBe(true);
  expect(open({ ...env, STAGE9B_PREFLIGHT_HTTPS_LAUNCH: undefined })).toBeUndefined();
});

it("rejects a non-private or aliased directory and an arm file with an unrecognized envelope", () => {
  const publicDir = join(dir, "public"), alias = join(dir, "alias");
  mkdirSync(publicDir, { mode: 0o700 });
  // Ensure this synthetic directory is non-private even with umask 077.
  chmodSync(publicDir, 0o755);
  expect(statSync(publicDir).mode & 0o777).toBe(0o755);
  symlinkSync(dir, alias);
  expect(arm({ ...env, STAGE9B_CALLBACK_DIAGNOSTIC_DIR: publicDir })).toBe(false);
  expect(arm({ ...env, STAGE9B_CALLBACK_DIAGNOSTIC_DIR: alias })).toBe(false);
  writeFileSync(join(dir, "armed.json"), JSON.stringify({ expiresAt: end, secret: "synthetic-do-not-write" }), { mode: 0o600 });
  expect(open()).toBeUndefined();
  expect(arm()).toBe(false);
});

it("does not follow arm-file symlinks and bounds malformed or oversized arming input", () => {
  const before = join(dir, "other");
  writeFileSync(before, JSON.stringify({ expiresAt: end }), { mode: 0o600 });
  symlinkSync(before, join(dir, "armed.json"));
  expect(open()).toBeUndefined();
  expect(arm()).toBe(false);
  rmSync(join(dir, "armed.json"));
  writeFileSync(join(dir, "armed.json"), " ".repeat(129), { mode: 0o600 });
  expect(open()).toBeUndefined();
});

it("arms once inside the original ten-minute window and stops recording at the exact deadline", () => {
  expect(arm(env, "b".repeat(64))).toBe(false);
  expect(arm(env, seller, new Date(end + 1).toISOString())).toBe(false);
  expect(arm(env, seller, new Date(started).toISOString())).toBe(false);
  expect(arm()).toBe(true);
  expect(arm()).toBe(false);
  let now = end - 1;
  const sink = open(env, () => now)!;
  sink.unbound("accepted-route-entered");
  expect(open(env, () => end)).toBeUndefined();
  now = end;
  sink.consumed(verified);
  sink.unbound("session-verified");
  expect(readdirSync(dir).sort()).toEqual(["armed.json", "unbound-accepted-route-entered.json"]);
});

it("keeps uncorrelated activity separate and claims only one committed timeline across instances", () => {
  expect(arm()).toBe(true);
  const noise = open()!, current = open()!, replay = open()!;
  noise.unbound("origin-refused");
  noise.consumed({ ...verified, sellerId: "a".repeat(64) });
  noise.consumed({ ...verified, expiresAt: new Date(end - 1).toISOString() });
  noise.consumed({ ...verified, scopes: [EBAY_DISCOVERY_SCOPES[0]] });
  noise.bound("saved");
  expect(readdirSync(dir).some(name => name.startsWith("bound-"))).toBe(false);
  current.consumed(verified);
  replay.consumed(verified);
  replay.bound("saved");
  expect(readdirSync(dir)).not.toContain("bound-saved.json");
  current.bound("saved");
  expect(JSON.parse(readFileSync(join(dir, "bound-saved.json"), "utf8"))).toEqual({
    at: new Date(started).toISOString(), phase: "saved",
  });
});

it("stores only the fixed vocabulary and timestamps, with a hard file and size bound", () => {
  expect(arm()).toBe(true);
  let now = started;
  const sink = open(env, () => now)!;
  sink.consumed(verified);
  for (let round = 0; round < 3; round++) {
    for (const phase of UNBOUND_CALLBACK_EVENTS) sink.unbound(phase);
    for (const phase of BOUND_CALLBACK_EVENTS) sink.bound(phase);
    now++;
  }
  const files = readdirSync(dir);
  expect(files).toHaveLength(UNBOUND_CALLBACK_EVENTS.length + BOUND_CALLBACK_EVENTS.length + 1);
  expect(files.map(name => statSync(join(dir, name)).size).reduce((a, b) => a + b, 0)).toBeLessThan(4096);
  for (const file of files) {
    const path = join(dir, file);
    expect(statSync(path).mode & 0o077).toBe(0);
    const result = JSON.parse(readFileSync(path, "utf8"));
    if (file === "armed.json") expect(result).toEqual({ expiresAt: end });
    else expect(result).toEqual({ at: new Date(started).toISOString(), phase: file.replace(/^(?:unbound|bound)-|\.json$/g, "") });
  }
});
