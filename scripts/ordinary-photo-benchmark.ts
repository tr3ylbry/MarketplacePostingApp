import { mkdir, writeFile, readFile } from "node:fs/promises";
import { resolve } from "node:path";
import { createHash } from "node:crypto";
import { installPhotoBenchmarkGuards } from "./ordinary-photo-offline.mjs";

// No environment loading, browser input, image-file input, URL or tuning flags.
const args = process.argv.slice(2);
if (args.length !== 2 || args[0] !== "--output" || !args[1]) {
  process.stderr.write("Use --output NEW_GENERATED_REPORT_DIRECTORY.\n"); process.exitCode = 2;
} else {
  const guards = installPhotoBenchmarkGuards();
  let phase = "setup";
  try {
    const output = resolve(args[1]); await mkdir(output, { recursive: false, mode: 0o700 });
    const { runPhotoSplit, calibrationLock, photoBenchmarkSummary, renderPhotoBenchmark } = await import("../src/test/ordinaryPhotoBenchmark");
    const sources = ["src/test/ordinaryPhotoComparison.ts", "src/test/ordinaryPhotoFixtures.ts", "src/test/ordinaryPhotoBenchmark.ts", "scripts/ordinary-photo-benchmark.ts", "scripts/ordinary-photo-offline.mjs"];
    const harnessSources = Object.fromEntries(await Promise.all(sources.map(async path => [path, createHash("sha256").update(await readFile(new URL("../" + path, import.meta.url))).digest("hex")])));
    phase = "calibration";
    const signal = AbortSignal.timeout(120_000), calibration = await runPhotoSplit("calibration", signal);
    const lock = calibrationLock(calibration);
    // Persist the locked calibration result BEFORE generating a validation scene.
    await writeFile(resolve(output, "calibration-lock.json"), JSON.stringify({ ...lock, harnessSources }, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    process.stdout.write(JSON.stringify({ phase: "calibration-locked", cases: calibration.rows.length, planHash: lock.planHash }) + "\n");
    phase = "validation";
    const validation = await runPhotoSplit("validation", signal), summary = { ...photoBenchmarkSummary(calibration, validation, lock), harnessSources };
    guards.assertClean();
    await writeFile(resolve(output, "results.json"), JSON.stringify(summary, null, 2) + "\n", { flag: "wx", mode: 0o600 });
    await writeFile(resolve(output, "report.html"), renderPhotoBenchmark(summary, [...calibration.gallery, ...validation.gallery]), { flag: "wx", mode: 0o600 });
    process.stdout.write(JSON.stringify({ phase: "completed", cases: calibration.rows.length + validation.rows.length, policies: summary.policies, providerRequests: 0, guardViolations: guards.count(), realAdmission: false }) + "\n");
  } catch (error) { const reason = error && typeof error === "object" && "reason" in error && ["invalid", "bounds", "cancelled", "deadline", "busy"].includes(String(error.reason)) ? String(error.reason) : "unavailable";
    process.stderr.write(JSON.stringify({ phase, reason, guardViolations: guards.count(), stopped: true, providerRequests: 0 }) + "\n"); process.exitCode = 1; }
  finally { guards.close(); }
}
