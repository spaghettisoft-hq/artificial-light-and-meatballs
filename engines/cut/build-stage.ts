// Needs esbuild and the source, so the worker's bundle leaves this file out and brings along what it made.
import { basename } from "node:path";
import { fileURLToPath } from "node:url";
import { build } from "esbuild";

const PAGE = '<!doctype html><meta charset="utf-8"><link rel="stylesheet" href="/stage.css"><script type="module" src="/stage.js"></script>';

/** Every file of the page that draws, by its name. It takes a few dozen milliseconds. */
export async function buildStage(): Promise<Map<string, Uint8Array>> {
  const { outputFiles } = await build({
    entryPoints: [fileURLToPath(new URL("./page/stage.ts", import.meta.url))],
    bundle: true,
    write: false,
    format: "esm",
    outdir: "/",
    entryNames: "stage",
    assetNames: "[name]-[hash]",
    loader: { ".woff2": "file", ".woff": "file", ".svg": "file", ".png": "file", ".webp": "file" },
    logLevel: "silent",
  });
  return new Map([["index.html", Buffer.from(PAGE)], ...outputFiles.map(({ path, contents }) => [basename(path), contents] as const)]);
}
