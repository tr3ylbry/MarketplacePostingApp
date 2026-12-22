// Synthetic recovery only. No connection string, dump path or container argument.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomBytes } from "node:crypto";
import { setTimeout as delay } from "node:timers/promises";
import { readMigrationFiles } from "drizzle-orm/migrator";
import { drizzle } from "drizzle-orm/node-postgres";
import { migrate } from "drizzle-orm/node-postgres/migrator";
import { Pool } from "pg";
import * as schema from "../src/infrastructure/db/schema";
import { DrizzleListingRepository } from "../src/infrastructure/repositories/drizzleListingRepository";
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

async function seed(pool: Pool) {
  const db = drizzle(pool, { schema });
  await migrate(db, { migrationsFolder: "drizzle" });
  await db.insert(schema.users).values(["owner", "other"].map(id => ({ id, name: "Demo", email: id + "@example.test" })));
  const repository = new DrizzleListingRepository(db);
  await repository.create("owner", listing);
  await repository.setManualPost("owner", listing.id, "offerup", true, listing.updatedAt);
  const saved = await repository.getById("owner", listing.id);
  assert(saved);
  const option = { id: "example", name: "Demo" };
  await db.insert(schema.reverbDraftRequests).values({
    listingId: listing.id, ownerId: "owner", shopId: "example", environment: "sandbox", id: "review",
    connectionVersion: "test", listingVersion: saved.updatedAt, selection: { category: option, condition: option },
    postAttempted: true, expiresAt: deadline,
  });
  await db.insert(schema.imageCleanup).values({ pathname: "synthetic/placeholder", notBefore: deadline });
}

async function verify(pool: Pool, database: string) {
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
  return saved;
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
    try { await seed(writer); } finally { await writer.end(); }
    stage = "backup and restore";
    inside("pg_dump", "-Fc", "-f", "/tmp/fixture.dump", "source_test");
    inside("createdb", "-T", "template0", "restore_test");
    inside("pg_restore", "--single-transaction", "--exit-on-error", "-d", "restore_test", "/tmp/fixture.dump");
    stage = "read-only comparison";
    const original = connect("source_test", true);
    const restored = connect("restore_test", true);
    try {
      assert.deepEqual(await verify(restored, "restore_test"), await verify(original, "source_test"));
    } finally { await Promise.all([original.end(), restored.end()]); }
  } finally {
    try { local("stop", id); stopped = true; }
    catch { console.error("Temporary instance cleanup could not be confirmed."); }
  }
  stage = "temporary instance cleanup";
  assert(stopped);
  console.log(JSON.stringify({ restored: true, migrations: expected.length, guards: guardNames.length,
    ownerIsolation: true, manualNotes: 1, unresolvedRequests: 1, cleanupDeadlines: 1, stopped: true }));
}

rehearse().catch(() => {
  console.error("Recovery rehearsal stopped during " + stage + ".");
  process.exitCode = 1;
});
