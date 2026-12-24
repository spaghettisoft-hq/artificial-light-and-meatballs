import { defineConfig } from "@playwright/test";

/** A whole review in real browsers against a real, throwaway studio. Run it with `npm run e2e:review`. */
export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  globalSetup: "./studio.ts",
  outputDir: "../../../.run/e2e-review",
  timeout: 90_000,
  // The tests share one studio, and one of them measures time.
  workers: 1,
  fullyParallel: false,
  // Playwright's WebKit sometimes stalls while opening a page. A second try is reported as flaky.
  retries: 1,
  reporter: [["list"]],
  projects: [
    // Playwright's device profiles say they are Windows, and then Command is not a key.
    { name: "chromium", use: { browserName: "chromium", viewport: { width: 1200, height: 800 } } },
    { name: "webkit", use: { browserName: "webkit", viewport: { width: 1200, height: 800 } } },
  ],
});
