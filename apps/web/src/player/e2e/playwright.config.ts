import { defineConfig, devices } from "@playwright/test";

/** Two worktrees on one Mac need two ports. */
const PORT = Number(process.env.ALM_E2E_PORT ?? 5473);

/** Measures the player in real browsers. Run it with `npm run e2e:player`. */
export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  outputDir: "../../../.run/e2e",
  timeout: 60_000,
  // Timing tests that share a machine with each other measure each other.
  workers: 1,
  fullyParallel: false,
  // Two more tries, for the WebKit freeze described in browser.ts. It is reported as flaky, so
  // it is never hidden.
  retries: 2,
  reporter: [["list"]],
  use: { baseURL: `http://127.0.0.1:${PORT}`, viewport: { width: 1280, height: 720 } },
  projects: [
    { name: "webkit", use: { ...devices["Desktop Safari"], viewport: { width: 1280, height: 720 } } },
    { name: "chromium", use: { ...devices["Desktop Chrome"], viewport: { width: 1280, height: 720 } } },
  ],
  webServer: {
    command: `node scripts/make-test-media.mjs && npx vite --port ${PORT} --strictPort --bypass-lock --host 127.0.0.1`,
    cwd: "../../..",
    url: `http://127.0.0.1:${PORT}/player-lab.html`,
    reuseExistingServer: false,
    timeout: 120_000,
  },
});
