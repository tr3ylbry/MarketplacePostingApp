import { createHash } from "node:crypto";
import { closeSync, constants, fstatSync, openSync, readSync } from "node:fs";
import { z } from "zod";
import { parseCaptureJson } from "../src/application/ebayCaptureReport";
import { mediaHash, mediaId, mediaRecipe } from "../src/application/ebayRealMedia";
import { ownerIdSchema } from "../src/application/owner";

const sha = z.string().regex(/^[a-f0-9]{40}$/);
const primaryPlanSchema = z.strictObject({
  mode: z.literal("primary-feasibility-manual-v1"),
  requestCeiling: z.literal(2),
  fixtureReadCeiling: z.literal(1),
  checkout: z.strictObject({ head: sha, tree: sha, lockfile: mediaHash }).readonly(),
  database: z.string().regex(/^[A-Za-z_][A-Za-z0-9_-]{0,62}$/),
  sessionHash: mediaHash,
  binding: z.strictObject({
    ownerId: ownerIdSchema, listingId: mediaId, imageId: mediaId, listingVersion: z.iso.datetime({ precision: 3 }),
    connectionId: mediaId, connectionVersion: mediaId, configHash: mediaHash, grantHash: mediaHash,
    sellerKey: mediaHash, sourceVersion: mediaHash, imageOrder: z.literal(0),
  }).readonly(),
  sourceDigest: mediaHash, derivativeDigest: mediaHash, derivativeRecipe: mediaRecipe, comparisonRecipe: mediaRecipe,
}).readonly();

export type PrimaryExecutionPlan = z.infer<typeof primaryPlanSchema>;
const MAX_BUNDLE_BYTES = 4096;

/** Read the approved bytes once. No cookie, bearer secret, URL or path to a
 * photo is accepted by this envelope. Its checksum never grants approval. */
export function readPrimaryExecutionPlan(path: string, seal: string): PrimaryExecutionPlan {
  const buffer = Buffer.alloc(MAX_BUNDLE_BYTES + 1);
  let fd: number | undefined;
  try {
    fd = openSync(path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK);
    const stat = fstatSync(fd);
    if (!stat.isFile() || typeof process.getuid !== "function" || stat.uid !== process.getuid() ||
      (stat.mode & 0o077) !== 0 || stat.size < 1 || stat.size > MAX_BUNDLE_BYTES) throw Error();
    let size = 0;
    while (size < buffer.length) {
      const n = readSync(fd, buffer, size, buffer.length - size, null);
      if (!n) break;
      size += n;
    }
    const bytes = buffer.subarray(0, size);
    if (size !== stat.size || createHash("sha256").update(bytes).digest("hex") !== seal) throw Error();
    return primaryPlanSchema.parse(parseCaptureJson(bytes));
  } catch { throw Object.assign(new Error("Sealed primary plan refused."), { code: "configuration" }); }
  finally { buffer.fill(0); if (fd !== undefined) closeSync(fd); }
}

export function assertPrimaryLaunchEnvironment(env: NodeJS.ProcessEnv) {
  const unsafe = ["NODE_OPTIONS", "NODE_PATH", "NODE_EXTRA_CA_CERTS", "TSX_TSCONFIG_PATH", "HTTP_PROXY", "HTTPS_PROXY", "ALL_PROXY", "http_proxy", "https_proxy", "all_proxy",
    "VERCEL_BLOB_API_URL", "NEXT_PUBLIC_VERCEL_BLOB_API_URL", "VERCEL_BLOB_API_VERSION_OVERRIDE", "NEXT_PUBLIC_VERCEL_BLOB_API_VERSION_OVERRIDE",
    "VERCEL_BLOB_PROXY_THROUGH_ALTERNATIVE_API", "NEXT_PUBLIC_VERCEL_BLOB_PROXY_THROUGH_ALTERNATIVE_API", "DEBUG", "NEXT_PUBLIC_DEBUG"];
  if (process.versions.node.split(".")[0] !== "24" || env.VERCEL || env.MARKETPLACE_TEST_BUILD || env.LOCAL_IMAGE_OPERATOR_ID ||
    (env.NODE_ENV && env.NODE_ENV !== "development") || env.NODE_TLS_REJECT_UNAUTHORIZED === "0" ||
    unsafe.some(key => !!env[key]) || Object.keys(env).some(key => key.startsWith("GIT_") && !!env[key])) {
    throw Object.assign(new Error("Local primary execution environment refused."), { code: "configuration" });
  }
}
