import react from "@vitejs/plugin-react";
import type { Plugin } from "vite";
import { defineConfig } from "vitest/config";

const api = process.env.ALM_API ?? "http://127.0.0.1:4300";

/** Asks for the two reading fonts before the stylesheet does, so text does not shift. */
function preloadFonts(): Plugin {
  return {
    name: "alm-preload-fonts",
    transformIndexHtml(_html, context) {
      const files = Object.keys(context.bundle ?? {});
      const wanted = files.filter((file) => /(hubot|mona)-sans-latin-wght-normal.*\.woff2$/.test(file));
      return wanted.map((file) => ({
        tag: "link",
        attrs: { rel: "preload", as: "font", type: "font/woff2", crossorigin: "", href: `/${file}` },
        injectTo: "head",
      }));
    },
  };
}

/**
 * Where nothing can hover, `:hover` never matches. A tap leaves it stuck on, and Safari spends the
 * first tap on showing what a hover would show. src/shell/touch.ts sets `data-touch`.
 */
function hoverNeedsAPointer(): Plugin {
  return {
    name: "alm-hover-needs-a-pointer",
    enforce: "pre",
    transform: {
      filter: { id: /\.css$/ },
      handler: (code) => code.replace(/:hover\b/g, ":where(:root:not([data-touch]) *):hover"),
    },
  };
}

export default defineConfig({
  plugins: [react(), hoverNeedsAPointer(), preloadFonts()],
  // Only a worker uses these. Finding them at the first upload would reload the page under it.
  optimizeDeps: { include: ["@noble/hashes/sha2.js", "@noble/hashes/utils.js"] },
  // The list of providers is outside this folder, and everybody reads the same one. So are the steps of effects, which the page
  // draws its preview with and the worker the clip.
  server: { proxy: { "/api": api, "/media": api }, fs: { allow: [".", "../../providers", "../../engines/postfx"] } },
  test: { environment: "jsdom", include: ["src/**/*.test.{ts,tsx}"], setupFiles: ["./src/test/setup.ts"], testTimeout: 60_000 },
});
