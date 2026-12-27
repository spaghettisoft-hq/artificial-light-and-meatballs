#!/usr/bin/env node
// Builds the worker as plain JavaScript in one folder, for the desktop app's own Node. README.md says what is in it.
//
//   node apps/worker/scripts/bundle.mjs [--out <folder>] [--entry <name>=<file>]
//
// `--entry` adds a script of your own, which a test uses to look at the bundle from the inside.
import { cp, mkdir, readdir, readFile, rm, writeFile } from "node:fs/promises";
import { createRequire } from "node:module";
import { basename, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { buildStage } from "../../../engines/cut/build-stage.ts";
import { buildPrevis } from "../../../engines/previs/build-previs.ts";

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const engines = join(repo, "engines");
// esbuild is one of the engines' packages.
const { build } = createRequire(join(engines, "package.json"))("esbuild");

/** Only this script writes it, so a folder that has it can be emptied. A name in a `package.json` could be anybody's. */
const MARKER = ".alm-worker-bundle";
/** What stays a package of its own next to the bundle, because it brings programs along or finds its files by itself. */
const EXTERNAL = ["@fugood/whisper.node", "onnxruntime-node", "playwright-core", "webgpu"];
/** Nothing imports this one: `engines/postfx/gpu.ts` names the file in it that is for this system. */
const BY_PATH = ["webgpu"];
/** Packages that end up inside a script here. Each one's license goes where the script goes. */
const INSIDE = { three: "three", vgpu: "vgpu", "vgpu-core": "@vgpu/core", "vgpu-adapter-node": "@vgpu/adapter-node", "vgpu-wgsl": "@vgpu/wgsl" };

const { values } = parseArgs({ options: { out: { type: "string" }, entry: { type: "string", multiple: true, default: [] } } });
const out = values.out ? resolve(values.out) : join(repo, "apps/worker/dist/bundle");
const more = Object.fromEntries(values.entry.map((one) => [one.slice(0, one.indexOf("=")), resolve(one.slice(one.indexOf("=") + 1))]));

/** What only the source needs, or finds somewhere else. */
const forTheBundle = {
  name: "for-the-bundle",
  setup({ onLoad, onResolve }) {
    // Every import is already resolved.
    onLoad({ filter: /[\\/]apps[\\/]worker[\\/]src[\\/]resolve\.ts$/ }, () => ({ contents: "" }));
    // The page is already built, and esbuild isn't here.
    onLoad({ filter: /[\\/]engines[\\/]cut[\\/]build-stage\.ts$/ }, () => ({ contents: 'export const buildStage = () => { throw new Error("The page that draws is missing from the bundle."); };' }));
    onLoad({ filter: /[\\/]engines[\\/]previs[\\/]build-previs\.ts$/ }, () => ({ contents: 'export const buildPrevis = () => { throw new Error("The page that draws in 3D is missing from the bundle."); };' }));
    // It stays a file, so what the app ships can be read and checked.
    onResolve({ filter: /^\.\/catalog\.json$/ }, ({ importer }) => (relative(engines, importer) === join("tools", "catalog.ts") ? { path: "./tools/catalog.json", external: true } : undefined));
  },
};

/** Each adapter for a model is a script of its own, found by its name. `engines/audio/adapters.ts` loads the one that a model names. */
const adapters = (await readdir(join(engines, "audio/adapters"))).filter((name) => name.endsWith(".ts")).map((name) => [`adapter-${basename(name, ".ts")}`, join(engines, "audio/adapters", name)]);

await clear(out);
for (const page of ["stage", "previs"]) await mkdir(join(out, page), { recursive: true });
// Before the rest, so a build that breaks off can be done again.
await writeFile(join(out, MARKER), "Made by apps/worker/scripts/bundle.mjs, which deletes this whole folder when it builds again.\n");
const { metafile } = await build({
  entryPoints: {
    main: join(repo, "apps/worker/src/main.ts"),
    "tts-child": join(engines, "voice/child.ts"),
    "stt-child": join(engines, "voice/listener-child.ts"),
    "phonemes-child": join(engines, "voice/phonemizer-child.ts"),
    "postfx-child": join(engines, "postfx/child.ts"),
    ...Object.fromEntries(adapters),
    ...more,
  },
  outdir: out,
  bundle: true,
  // Keeps an adapter's package from loading before the adapter does. All scripts have to lie in one folder: `engines/shipped.ts` starts from it.
  splitting: true,
  chunkNames: "chunk-[hash]",
  format: "esm",
  platform: "node",
  target: "node24",
  external: EXTERNAL,
  plugins: [forTheBundle],
  metafile: true,
  logLevel: "warning",
});
for (const [name, contents] of await buildStage()) await writeFile(join(out, "stage", name), contents);
for (const [name, contents] of await buildPrevis()) await writeFile(join(out, "previs", name), contents);
for (const [name, from] of Object.entries(INSIDE)) await cp(join(engines, "node_modules", from, "LICENSE"), join(out, "licenses", `${name}.txt`));
await cp(join(engines, "fonts"), join(out, "fonts"), { recursive: true });
// ALM's side of the models that run in the director's own Python. Python may have left its own copies beside them.
await cp(join(engines, "audio/runners"), join(out, "runners"), { recursive: true, filter: (path) => !path.includes("__pycache__") });
await mkdir(join(out, "tools"));
await cp(join(engines, "tools/catalog.json"), join(out, "tools/catalog.json"));
await cp(join(repo, "agents"), join(out, "agents"), { recursive: true, filter: (path) => !/[\\/]\.[^\\/]*$/.test(path) });

const { version, license, dependencies, overrides } = JSON.parse(await readFile(join(engines, "package.json"), "utf8"));
const used = new Set(Object.values(metafile.outputs).flatMap(({ imports }) => imports.filter(({ external }) => external).map(({ path }) => path)));
const manifest = {
  name: "alm-worker-bundle", private: true, version, license, type: "module",
  description: "The worker of ALM. Its dependencies have to be installed next to it.",
  dependencies: Object.fromEntries(EXTERNAL.filter((name) => used.has(name) || BY_PATH.includes(name)).map((name) => [name, dependencies[name]])),
  overrides,
};
await writeFile(join(out, "package.json"), `${JSON.stringify(manifest, null, 2)}\n`);
console.log(`Built ${out}`);

/** Only empties a folder that this script filled. */
async function clear(folder) {
  const names = await readdir(folder).catch((error) => {
    if (error.code === "ENOENT") return [];
    throw error;
  });
  if (names.length === 0) return;
  if (!names.includes(MARKER)) throw new Error(`${folder} holds something else. Choose another folder, or empty it first.`);
  await rm(folder, { recursive: true, maxRetries: 3 });
}
