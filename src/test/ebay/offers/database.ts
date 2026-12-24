import { sql } from "drizzle-orm";
import type { NodePgDatabase } from "drizzle-orm/node-postgres";
import type * as schema from "../../../infrastructure/db/schema";

export type Database = NodePgDatabase<typeof schema>;

export function simulationDatabaseUrl() {
  const raw = process.env.TEST_DATABASE_URL;
  const url = raw && URL.parse(raw);
  if (process.env.MARKETPLACE_TEST_BUILD !== "1" || process.env.VERCEL || !process.env.TEST_EBAY_SECRET ||
      !raw || !url || raw !== process.env.DATABASE_URL || !["postgres:", "postgresql:"].includes(url.protocol) ||
      !["localhost", "127.0.0.1"].includes(url.hostname) || !/^\/[a-z0-9_]+_test$/.test(url.pathname) ||
      url.search || url.hash) throw new Error("Local offer simulation unavailable.");
  return raw;
}

export async function isolated(db: Pick<Database, "execute">, name: string) {
  const actual = await db.execute(sql`SELECT current_database() AS name`);
  if (process.env.VERCEL || !/^[a-z0-9_]+_test$/.test(name) || actual.rows[0]?.name !== name) {
    throw new Error("Disposable test database required.");
  }
}

// Installed by the isolated Playwright launcher or a disposable integration test only.
// No production migration or in-request schema setup.
export async function installOfferFixtures(db: Database, name: string) {
  await db.transaction(async tx => {
    await isolated(tx, name);
    await tx.execute(sql`
      CREATE SCHEMA IF NOT EXISTS offer_test;
      CREATE TABLE IF NOT EXISTS offer_test.selection_pin (
        listing_id text PRIMARY KEY, owner_id text NOT NULL, seller text NOT NULL
      );
      CREATE TABLE IF NOT EXISTS offer_test.selection_dispatch (
        listing_id text NOT NULL REFERENCES offer_test.selection_pin(listing_id),
        operation text NOT NULL CHECK (operation IN ('create','verify')), value text NOT NULL
      );
      CREATE TABLE IF NOT EXISTS offer_test.enabled_drafts (
        listing_id text PRIMARY KEY, owner_id text NOT NULL
      );
      CREATE TABLE IF NOT EXISTS offer_test.attempts (
        id uuid PRIMARY KEY, owner_id text NOT NULL, listing_id text NOT NULL UNIQUE,
        seller text NOT NULL, sku text NOT NULL, binding text NOT NULL, UNIQUE(seller, sku)
      );
      CREATE TABLE IF NOT EXISTS offer_test.history (
        seq bigint GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
        attempt uuid NOT NULL REFERENCES offer_test.attempts(id),
        step text NOT NULL CHECK(step IN ('item-intent','offer-intent','created','confirmed','cleanup-intent','removed','review')),
        offer_id uuid, UNIQUE(attempt, step),
        CHECK ((step IN ('created','confirmed','cleanup-intent','removed')) = (offer_id IS NOT NULL))
      );
      CREATE TABLE IF NOT EXISTS offer_test.items (
        seller text NOT NULL, sku text NOT NULL, attempt uuid NOT NULL UNIQUE, body jsonb NOT NULL,
        PRIMARY KEY(seller, sku)
      );
      CREATE TABLE IF NOT EXISTS offer_test.offers (
        id uuid PRIMARY KEY, seller text NOT NULL, sku text NOT NULL, attempt uuid NOT NULL UNIQUE,
        body jsonb NOT NULL, status text NOT NULL, UNIQUE(seller, sku),
        FOREIGN KEY(seller, sku) REFERENCES offer_test.items(seller, sku)
      );
    `);
  });
}
