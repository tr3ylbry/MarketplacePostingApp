import { defineConfig } from "@playwright/test";

// Keep this check independent of the application server and test database.
export default defineConfig({
  testDir: "../../e2e",
  testMatch: "private-preview.spec.ts",
  outputDir: "../../test-results/sample",
  use: { offline: true, serviceWorkers: "block" },
});
