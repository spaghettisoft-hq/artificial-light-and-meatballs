import { defineConfig } from "@playwright/test";

/** The built page in real browsers, as GitHub Pages serves it. `npm run build` comes first. */
export default defineConfig({
  testDir: ".",
  testMatch: "*.e2e.ts",
  outputDir: "../.run/e2e",
  timeout: 60_000,
  retries: process.env.CI ? 1 : 0,
  expect: { timeout: 10_000 },
  reporter: [["list"]],
  use: { baseURL: "http://127.0.0.1:4179", viewport: { width: 1200, height: 820 } },
  webServer: { command: "npx vite preview --host 127.0.0.1 --port 4179 --strictPort", url: "http://127.0.0.1:4179", cwd: "..", reuseExistingServer: false },
  projects: [
    { name: "chromium", use: { browserName: "chromium" } },
    { name: "webkit", use: { browserName: "webkit" } },
  ],
});
