// Needs esbuild and the source, so the worker's bundle leaves this file out and brings along what it made.
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const PAGE = '<!doctype html><meta charset="utf-8"><title>Previs</title><script type="module" src="/previs.js"></script>';

/** Every file of the page that draws in 3D, by its name. three.js is in it, so it asks nobody for anything. */
export async function buildPrevis(): Promise<Map<string, Uint8Array>> {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL("./page/previs.ts", import.meta.url))],
    bundle: true,
    write: false,
    format: "esm",
    target: "es2023",
    minify: true,
    legalComments: "inline",
    outdir: "/",
    entryNames: "previs",
    logLevel: "silent",
  });
  return new Map([["index.html", Buffer.from(PAGE)], ...outputFiles.map(({ path, contents }) => [basename(path), contents] as const)]);
}
