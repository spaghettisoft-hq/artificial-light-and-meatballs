import { defineConfig } from "@playwright/test";

/** From an idea to a finished picture, against a real, throwaway studio with a worker. `npm run e2e:images`. */
export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  globalSetup: "./studio.ts",
  outputDir: "../../../.run/e2e-images",
  timeout: 90_000,
  // The tests share one studio, and one of them measures time.
  workers: 1,
  fullyParallel: false,
  // Playwright's WebKit sometimes stalls while opening a page. A second try is reported as flaky.
  retries: 1,
  reporter: [["list"]],
  projects: [
    { name: "chromium", use: { browserName: "chromium", viewport: { width: 1200, height: 800 } } },
    { name: "webkit", use: { browserName: "webkit", viewport: { width: 1200, height: 800 } } },
  ],
});
