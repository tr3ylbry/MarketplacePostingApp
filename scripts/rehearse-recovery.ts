// Synthetic recovery only. No connection string, dump path or container argument.
import { seedInterruptedOffer, verifyInterruptedOffer } from "./recovery-offer";
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { createHash, randomBytes } from "node:crypto";
import sharp from "sharp";
import { setTimeout as delay } from "node:timers/promises";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import * as schema from "../src/infrastructure/db/schema";
import { DrizzleListingRepository } from "../src/infrastructure/repositories/drizzleListingRepository";
import { DrizzleImageRepository } from "../src/infrastructure/repositories/drizzleImageRepository";
import { DrizzleReverbRepository } from "../src/infrastructure/repositories/drizzleReverbRepository";
import { CredentialCipher } from "../src/infrastructure/reverb/credentialCipher";
import { PrivateImagePreparationError } from "../src/application/ebayPrivateImages";
import { collectPrivateImage } from "../src/infrastructure/storage/readPrivateImage";
import { listingFixture } from "../src/test/fixtures";
import { isManualNote } from "../src/domain/marketplaceListing";

const expected = readMigrationFiles({ migrationsFolder: "drizzle" }).map(m => [m.hash, String(m.folderMillis)]);
const guardNames = [
  "normal_media_attempt_guard", "normal_media_attempt_insert_final", "normal_media_attempt_update_final",
  "normal_media_receipt_lock", "normal_media_receipts_final", "normal_media_association_insert_final",
  "normal_media_association_update_final",
].sort();
const listing = listingFixture({ selectedPlatforms: ["ebay", "reverb", "offerup"] });
const deadline = new Date(Date.now() + 86_400_000).toISOString();

// These three pieces never come from a user, a configured key or an object store.
// Only the encrypted canary and photo metadata travel through the database dump.
const key = randomBytes(32).toString("hex");
const canary = randomBytes(24).toString("hex");
const context = JSON.stringify(["reverb-pat-v1", "owner", "sandbox"]);
const fingerprint = (bytes: Buffer) => createHash("sha256").update(bytes).digest("hex");
type PhotoArchive = { pathname: string; digest: string; png: Buffer };

async function seed(pool: Pool): Promise<PhotoArchive> {
  const db = drizzle(pool, { schema });
  await migrate(db, { migrationsFolder: "drizzle" });
  await db.insert(schema.users).values(["owner", "other"].map(id => ({ id, name: "Demo", email: id + "@example.test" })));
  const repository = new DrizzleListingRepository(db);
  await repository.create("owner", listing);
  await repository.setManualPost("owner", listing.id, "offerup", true, listing.updatedAt);
  const images = new DrizzleImageRepository(db);
  const png = await sharp({ create: { width: 32, height: 24, channels: 3, background: "#304080" } }).png().toBuffer();
  const upload = await images.reserve("owner", listing.id, {
    filename: "sample.png", contentType: "image/png", size: png.length,
  });
  const now = new Date().toISOString();
  await images.finalize("owner", listing.id, upload.id, {
    kind: "vercel-blob", pathname: upload.pathname, originalFilename: upload.filename, contentType: "image/png",
    size: png.length, uploadedAt: now,
  });
  await images.retainForProvider("owner", listing.id, upload.id, deadline);
  await new DrizzleReverbRepository(db).connect({
    ownerId: "owner", environment: "sandbox", version: "test", shopId: "example", shopName: "Demo",
    connectedAt: now, updatedAt: now, needsReconnect: false, ...new CredentialCipher(key).encrypt(canary, context),
  });
  const saved = await repository.getById("owner", listing.id);
  assert(saved);
  const option = { id: "example", name: "Demo" };
  await db.insert(schema.reverbDraftRequests).values({
    listingId: listing.id, ownerId: "owner", shopId: "example", environment: "sandbox", id: "review",
    connectionVersion: "test", listingVersion: saved.updatedAt, selection: { category: option, condition: option },
    postAttempted: true, expiresAt: deadline,
  });
  await db.insert(schema.imageCleanup).values({ pathname: "synthetic/placeholder", notBefore: deadline });
  await seedInterruptedOffer(db, saved);
  const archive = { pathname: upload.pathname, digest: fingerprint(png), png: Buffer.from(png) };
  png.fill(0);
  return archive;
}

async function verify(pool: Pool, database: string, archive: PhotoArchive) {
  const result = await pool.query("SELECT current_database() AS name, current_setting('transaction_read_only') AS ro");
  assert.deepEqual(result.rows, [{ name: database, ro: "on" }]);
  const journal = await pool.query("SELECT hash, created_at FROM drizzle.__drizzle_migrations ORDER BY id");
  assert.deepEqual(journal.rows.map(row => [row.hash, row.created_at]), expected);
  const triggers = await pool.query(`SELECT tgname FROM pg_trigger t JOIN pg_class c ON c.oid=t.tgrelid
    WHERE relnamespace='public'::regnamespace AND NOT tgisinternal AND tgenabled='O'
    AND starts_with(tgname,'normal_media_')`);
  assert.deepEqual(triggers.rows.map(row => row.tgname).sort(), guardNames);
  const db = drizzle(pool, { schema });
  const repo = new DrizzleListingRepository(db);
  assert.equal(await repo.getById("other", listing.id), null);
  const saved = await repo.getById("owner", listing.id);
  assert(saved);
  assert.deepEqual(saved.selectedPlatforms, listing.selectedPlatforms);
  assert.equal(saved.marketplaceListings.length, 1);
  assert(isManualNote(saved.marketplaceListings[0]));
  assert.equal(saved.marketplaceListings[0].marketplace, "offerup");
  assert.equal(saved.images.length, 1);
  const [photo] = saved.images;
  const { source } = photo;
  assert(source.kind === "vercel-blob");
  const images = new DrizzleImageRepository(db);
  assert.equal(await images.get("other", listing.id, photo.id), null);
  const retained = await db.select().from(schema.listingImages);
  assert.equal(retained.length, 1);
  const until = retained[0].providerRetainUntil;
  assert(until && new Date(until).toISOString() === deadline);
  const readCopy = async (bytes: Buffer) => {
    const recovered = await collectPrivateImage(source, {
      pathname: archive.pathname, size: bytes.length, contentType: "image/png",
      stream: new ReadableStream({ start(controller) { controller.enqueue(bytes); controller.close(); } }),
    }, AbortSignal.timeout(1000));
    try { assert.equal(fingerprint(recovered), archive.digest); }
    finally { recovered.fill(0); }
  };
  await readCopy(archive.png);
  await assert.rejects(readCopy(archive.png.subarray(1)), PrivateImagePreparationError);
  const damaged = Buffer.from(archive.png);
  damaged[0] ^= 1;
  await assert.rejects(readCopy(damaged), { code: "ERR_ASSERTION" });

  const connections = new DrizzleReverbRepository(db);
  assert.equal(await connections.connection("other", "sandbox"), null);
  const record = await connections.connection("owner", "sandbox");
  assert(record && record.shopId === "example" && record.version === "test");
  const cipher = new CredentialCipher(key);
  assert(cipher.decrypt(record, context) === canary);
  assert.throws(() => cipher.decrypt(record, JSON.stringify(["reverb-pat-v1", "other", "sandbox"])));
  assert.throws(() => new CredentialCipher(randomBytes(32).toString("hex")).decrypt(record, context));

  const requests = await db.select().from(schema.reverbDraftRequests);
  assert.equal(requests.length, 1);
  const [request] = requests;
  assert(request.ownerId === "owner" && request.listingId === listing.id && request.postAttempted && request.externalId === null);
  assert.equal(new Date(request.listingVersion).toISOString(), saved.updatedAt);
  const queue = await db.select().from(schema.imageCleanup);
  assert.equal(queue.length, 1);
  assert.equal(queue[0].pathname, "synthetic/placeholder");
  assert.equal(new Date(queue[0].notBefore).toISOString(), deadline);
  assert(Date.parse(deadline) > Date.now());
  return { saved, offer: await verifyInterruptedOffer(db, listing.id) };
}

let stage = "isolation";
async function rehearse() {
  assert.equal(process.argv.length, 2);
  assert(!Object.keys(process.env).some(key => /^(PG|DOCKER_|DATABASE_URL$|TEST_DATABASE_URL$)/.test(key)));
  const password = randomBytes(32).toString("hex");
  const env: NodeJS.ProcessEnv = { NODE_ENV: "test", PATH: process.env.PATH, HOME: process.env.HOME, POSTGRES_PASSWORD: password };
  function docker(...args: string[]) {
    return execFileSync("docker", args, { env, timeout: 60_000, stdio: ["ignore", "pipe", "pipe"], encoding: "utf8" }).trim();
  }
  const host = docker("context", "inspect", "--format", "{{.Endpoints.docker.Host}}");
  assert(host.startsWith("unix:///"));
  const local = (...args: string[]) => docker("--host", host, ...args);
  stage = "temporary database";
  const id = local("run", "--rm", "--detach", "--pull=never", "--tmpfs", "/var/lib/postgresql", "--tmpfs", "/tmp",
    "--publish", "127.0.0.1::5432", "--env", "POSTGRES_PASSWORD", "--env", "POSTGRES_DB=source_test", "postgres:18");
  assert.match(id, /^[a-f0-9]{64}$/);
  let stopped = false;
  let restoreMs: number;
  try {
    const inside = (...args: string[]) => local("exec", "--user", "postgres", id, ...args);
    const port = /^127\.0\.0\.1:(\d+)$/.exec(local("port", id, "5432/tcp"));
    assert(port);
    for (let i = 0; ; i++) {
      try { inside("pg_isready", "-h", "127.0.0.1", "-d", "source_test"); break; }
      catch (error) { if (i === 49) throw error; await delay(300); }
    }
    const localPort = Number(port[1]);
    function connect(database: string, readOnly: boolean) {
      return new Pool({ host: "127.0.0.1", port: localPort, user: "postgres", database,
        password, max: 1, connectionTimeoutMillis: 5000, options: readOnly ? "-c default_transaction_read_only=on" : "" });
    }
    stage = "synthetic seed";
    const writer = connect("source_test", false);
    let archive: PhotoArchive;
    try { archive = await seed(writer); } finally { await writer.end(); }
    stage = "backup and restore";
    const started = performance.now();
    inside("pg_dump", "-Fc", "-f", "/tmp/fixture.dump", "source_test");
    inside("createdb", "-T", "template0", "restore_test");
    inside("pg_restore", "--single-transaction", "--exit-on-error", "-d", "restore_test", "/tmp/fixture.dump");
    restoreMs = Math.round(performance.now() - started);
    stage = "read-only comparison";
    const original = connect("source_test", true);
    const restored = connect("restore_test", true);
    try {
      assert.deepEqual(await verify(restored, "restore_test", archive), await verify(original, "source_test", archive));
    } finally { await Promise.all([original.end(), restored.end()]); }
  } finally {
    try { local("stop", id); stopped = true; }
    catch { console.error("Temporary instance cleanup could not be confirmed."); }
  }
  stage = "temporary instance cleanup";
  assert(stopped);
  console.log(JSON.stringify({ restored: true, dumpAndRestoreMs: restoreMs, migrations: expected.length, guards: guardNames.length,
    photoBytes: true, photoRetention: true, syntheticKey: true, negativeControls: 4,
    ownerIsolation: true, manualNotes: 1, unresolvedRequests: 1, cleanupDeadlines: 1,
    unresolvedOffers: 1, sellerHolds: 1, inventoryGuards: 9, consumedActionIndex: true, stopped: true }));
}

rehearse().catch(() => {
  console.error("Recovery rehearsal stopped during " + stage + ".");
  process.exitCode = 1;
});
