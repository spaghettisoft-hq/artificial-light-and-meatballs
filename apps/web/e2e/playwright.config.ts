import { defineConfig } from "@playwright/test";

/**
 * Drives the real app against the real API and a throwaway database, in both engines.
 *
 *   npm run e2e         every way of losing words that was ever found
 *   npm run torture     random edits, crashes, lost connections and agents. ROUNDS and SEED change it
 *
 * ALM_E2E_URL points at a stack that is already running. Without it, one is started and stopped.
 */
export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  outputDir: "../../../.run/e2e",
  globalSetup: "./stack.ts",
  fullyParallel: true,
  workers: 4,
  timeout: 40_000,
  expect: { timeout: 8000 },
  reporter: [["list"]],
  use: { viewport: { width: 1200, height: 820 }, actionTimeout: 4000 },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
});
