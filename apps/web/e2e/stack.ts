import { fileURLToPath } from "node:url";
import { build, preview } from "vite";
import { openStack } from "../src/test/open-stack";

const at = (path: string) => fileURLToPath(new URL(path, import.meta.url));

/**
 * Builds the app and the bench, starts a private API and database, and returns what stops them. It
 * serves a build, as the director gets, so nobody's edit reloads a page in the middle of a test.
 */
export default async function startStack(): Promise<(() => Promise<void>) | undefined> {
  if (process.env.ALM_E2E_URL) return undefined;
  const { api, stop } = await openStack(["--no-seed", "--web", "none"]);
  const outDir = at("../../../.run/e2e-app");
  const root = at("..");
  const input = { index: at("../index.html"), bench: at("./bench.html"), card: at("./card.html") };
  await build({ root, logLevel: "error", build: { outDir, emptyOutDir: true, target: "es2023", rollupOptions: { input } } });
  const proxy = { "/api": api, "/media": api };
  const server = await preview({ root, logLevel: "error", build: { outDir }, preview: { host: "127.0.0.1", port: 0, proxy } });
  process.env.ALM_E2E_URL = server.resolvedUrls?.local[0]?.replace(/\/$/, "");
  return async () => {
    await server.close();
    await stop();
  };
}
