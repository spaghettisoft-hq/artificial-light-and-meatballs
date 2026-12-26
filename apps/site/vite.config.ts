import { readFileSync } from "node:fs";
import { fileURLToPath } from "node:url";
import { defineConfig, type Plugin } from "vite";
import { priceOf, usd } from "./src/money.ts";
import { providersHtml } from "./src/providers.ts";

const at = (path: string): string => fileURLToPath(new URL(path, import.meta.url));
const registry: unknown = JSON.parse(readFileSync(at("../../providers/registry.json"), "utf8"));

/**
 * Writes into the page what only the registry knows: who ALM works with, and what a clip costs. It happens at the build,
 * so the page says it without a script, and a new provider is on it by itself.
 */
function fromTheRegistry(): Plugin {
  const { perSecond, clipCents } = priceOf(registry);
  const words: Record<string, string> = { "%PULL%": usd(clipCents), "%PER_SECOND%": `$${perSecond}`, "<!-- providers -->": providersHtml(registry) };
  return {
    name: "alm-from-the-registry",
    transformIndexHtml: { order: "pre", handler: (html) => Object.entries(words).reduce((page, [mark, word]) => page.replaceAll(mark, word), html) },
  };
}

export default defineConfig({
  // It works at the top of a domain and in a folder.
  base: "./",
  plugins: [fromTheRegistry()],
  define: { __CLIP_CENTS__: JSON.stringify(priceOf(registry).clipCents) },
  // The mascot, the colors and the mark belong to the app and the brand, and are read from there.
  server: { fs: { allow: [at("../..")] } },
  build: { target: "es2023", assetsInlineLimit: 2048 },
});
