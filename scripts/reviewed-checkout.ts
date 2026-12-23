import { execFileSync } from "node:child_process";
import { createHash } from "node:crypto";
import { readFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { dirname, resolve } from "node:path";

// Bind to the executing module, not whichever repository the caller selected.
// Computing the URL loads no configuration and performs no Git operation.
export const OPERATOR_ROOT=resolve(dirname(fileURLToPath(import.meta.url)),"..");
export const OPERATOR_REQUIRED_FILES=Object.freeze([
  "package.json","package-lock.json","tsconfig.json","scripts/ebay-image-verification.ts","scripts/reviewed-checkout.ts",
  "scripts/image-verification-options.ts","scripts/image-verification-context.ts","scripts/image-verification-report.ts",
  "scripts/image-verification-cleanup.ts","scripts/image-verification-runtime.ts","scripts/local-session.ts","scripts/private-tty-input.ts",
]);
export function assertVerificationCheckout(head:string) {
  assertCheckout(head, OPERATOR_REQUIRED_FILES);
}

export const PRIMARY_OPERATOR_REQUIRED_FILES = Object.freeze([...OPERATOR_REQUIRED_FILES,
  "scripts/primary-feasibility-plan.ts", "scripts/primary-feasibility-runtime.ts", "scripts/primary-feasibility-report.ts",
  "scripts/primary-feasibility-accounting.ts", "src/infrastructure/ebay/diagnosticImageWorkflow.ts",
  "src/infrastructure/ebay/freshImageCapture.ts", "src/infrastructure/ebay/imageDownloader.ts",
  "src/infrastructure/storage/primaryRgbDiagnosticComparison.ts", "src/infrastructure/storage/ordinaryRgbComparison.ts",
  "src/infrastructure/storage/captureSource.ts", "drizzle/meta/_journal.json", "drizzle/0015_normal_media_authorization.sql",
  "drizzle/0016_verified_offer_sequence.sql",
  "drizzle/0017_selected_inventory_sku.sql",
]);
export function assertPrimaryFeasibilityCheckout(pins: { head: string; tree: string; lockfile: string }) {
  assertCheckout(pins.head, PRIMARY_OPERATOR_REQUIRED_FILES, pins);
}
export function assertCheckout(head: string, required: readonly string[], expected?: { tree: string; lockfile: string }) {
  const root=realpathSync(OPERATOR_ROOT);
  if(realpathSync(process.cwd())!==root||!/^[a-f0-9]{40}$/.test(head))throw Error("Reviewed checkout required.");
  const git=(args:string[])=>execFileSync("git",args,{
    cwd:root,encoding:"utf8",timeout:5000,maxBuffer:1_048_576,stdio:["ignore","pipe","pipe"],
    ...(expected ? { env: { PATH: process.env.PATH, NODE_ENV: "development" as const, GIT_OPTIONAL_LOCKS: "0", GIT_CONFIG_NOSYSTEM: "1",
      GIT_CONFIG_GLOBAL: "/dev/null", GIT_CONFIG_COUNT: "1", GIT_CONFIG_KEY_0: "core.fsmonitor", GIT_CONFIG_VALUE_0: "false" } } : {}),
  }).trim();
  if(realpathSync(git(["rev-parse","--show-toplevel"]))!==root||git(["rev-parse","HEAD"])!==head||
    git(["status","--porcelain","--untracked-files=no"]))throw Error("Reviewed checkout required.");
  const tracked=new Set(git(["ls-tree","-r","--name-only",head,"--",...required]).split("\n"));
  // Even ignored/untracked source could shadow a reviewed TS import. Do not
  // inspect its contents; refuse it. The original root workspace is unaffected.
  if(required.some(path=>!tracked.has(path))||git(["ls-files","--others","--","scripts","src","drizzle"]))throw Error("Reviewed checkout required.");
  if (expected && (git(["rev-parse", "HEAD^{tree}"]) !== expected.tree ||
    git(["ls-files", "-v"]).split("\n").some(line => !line.startsWith("H ")) ||
    createHash("sha256").update(readFileSync(resolve(root, "package-lock.json"))).digest("hex") !== expected.lockfile)) {
    throw Error("Reviewed checkout required.");
  }
}
