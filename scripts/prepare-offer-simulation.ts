import { Pool } from "pg";
import { drizzle } from "drizzle-orm/node-postgres";
import * as schema from "../src/infrastructure/db/schema";
import { installOfferFixtures, simulationDatabaseUrl } from "../src/test/ebay/offers/database";

const url = simulationDatabaseUrl();
const pool = new Pool({ connectionString: url, max: 1 });
try {
  await installOfferFixtures(drizzle(pool, { schema }), new URL(url).pathname.slice(1));
} finally { await pool.end(); }
