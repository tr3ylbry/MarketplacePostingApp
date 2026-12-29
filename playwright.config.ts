import { defineConfig } from "@playwright/test";
import { testDatabaseUrl } from "./src/test/testDatabase";
import { randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

const databaseUrl = testDatabaseUrl();
// The QR test alone creates a temporary key here and removes it after use.
const phoneDirectory = process.env.TEST_CAPTURE_DIRECTORY ??= join(tmpdir(), "capture-" + randomBytes(16).toString("hex"));
// Ephemeral secret shared only between this test process and its local server.
process.env.PLAYWRIGHT_AUTH_SECRET ??= randomBytes(32).toString("hex");
process.env.BETTER_AUTH_SECRET = process.env.PLAYWRIGHT_AUTH_SECRET;
process.env.TEST_STORAGE_SECRET ??= randomBytes(32).toString("hex");
process.env.TEST_REVERB_SECRET ??= randomBytes(32).toString("hex");
process.env.TEST_EBAY_SECRET ??= randomBytes(32).toString("hex");
process.env.EBAY_CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString("hex");
process.env.REVERB_CREDENTIAL_ENCRYPTION_KEY = randomBytes(32).toString("hex");
export default defineConfig({
  testDir: "./e2e", workers: 1, fullyParallel: false,
  retries: process.env.CI ? 1 : 0,
  use: { baseURL: "http://127.0.0.1:3100", trace: "retain-on-failure" },
  webServer: [{
    command: "npx tsx scripts/test-ebay.ts", url: "http://127.0.0.1:4313/health",
    env: { MARKETPLACE_TEST_BUILD: "1", TEST_EBAY_SECRET: process.env.TEST_EBAY_SECRET }, reuseExistingServer: false,
  }, {
    command: "npx tsx scripts/test-reverb.ts", url: "http://127.0.0.1:4312/health",
    env: { MARKETPLACE_TEST_BUILD: "1", TEST_REVERB_SECRET: process.env.TEST_REVERB_SECRET }, reuseExistingServer: false,
  }, {
    command: "npx tsx scripts/test-storage.ts", url: "http://127.0.0.1:4311/health",
    env: { MARKETPLACE_TEST_BUILD: "1", TEST_STORAGE_SECRET: process.env.TEST_STORAGE_SECRET },
    reuseExistingServer: false,
  }, {
    command: "npm run db:migrate && npx tsx scripts/prepare-offer-simulation.ts && npm run build && npm run start -- --port 3100",
    url: "http://127.0.0.1:3100/sign-in", reuseExistingServer: false,
    env: { MARKETPLACE_TEST_BUILD: "1", LISTING_STUDIO_PHONE_IP: "127.0.0.1", LISTING_STUDIO_PHONE_TLS: phoneDirectory,
      REVERB_ENVIRONMENT: "sandbox", REVERB_CREDENTIAL_ENCRYPTION_KEY: process.env.REVERB_CREDENTIAL_ENCRYPTION_KEY, TEST_REVERB_SECRET: process.env.TEST_REVERB_SECRET, EBAY_CREDENTIAL_ENCRYPTION_KEY: process.env.EBAY_CREDENTIAL_ENCRYPTION_KEY, TEST_EBAY_SECRET: process.env.TEST_EBAY_SECRET, TEST_DATABASE_URL: databaseUrl, TEST_STORAGE_SECRET: process.env.TEST_STORAGE_SECRET, DATABASE_URL: databaseUrl, BETTER_AUTH_URL: "http://127.0.0.1:3100", BETTER_AUTH_SECRET: process.env.BETTER_AUTH_SECRET, GITHUB_CLIENT_ID: "test-placeholder", GITHUB_CLIENT_SECRET: "test-placeholder" }, timeout: 180000,
  }],
});
