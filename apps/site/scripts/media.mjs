#!/usr/bin/env node
// The clips on the page. Recordings never go into Git, so they are files of a release, and media.json pins each by its
// size and SHA-256. Without them the page shows a still in place of each clip.
//
//   npm run media                      gets the clips that aren't here, and checks all of them
//   npm run media -- --from <folder>   takes them from a folder instead
//   npm run media -- --pin <folder>    writes media.json for the clips in a folder, before they go into a new release
//
// The clips in index.html are the ones it takes, no fewer and no others. So a page that asks for a clip nobody has isn't
// pinned, and isn't published either, because the workflow Website runs this first.
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const at = (path) => fileURLToPath(new URL(path, import.meta.url));
const LIST = at("../media.json");
const FOLDER = at("../public/media");
const { values } = parseArgs({ options: { from: { type: "string" }, pin: { type: "string" } } });

const list = JSON.parse(readFileSync(LIST, "utf8"));
const onThePage = [...new Set(Array.from(readFileSync(at("../index.html"), "utf8").matchAll(/"media\/([^"]+)"/g), ([, name]) => name))].sort();
/** @param {string[]} names @param {string} where */
function expectAll(names, where) {
  const missing = onThePage.filter((name) => !names.includes(name));
  const extra = names.filter((name) => !onThePage.includes(name));
  if (missing.length > 0) throw new Error(`The page shows ${missing.join(", ")}, which ${where} doesn't have.`);
  if (extra.length > 0) throw new Error(`${where} has ${extra.join(", ")}, which the page doesn't show.`);
}
const factsOf = (bytes) => ({ bytes: bytes.length, sha256: createHash("sha256").update(bytes).digest("hex") });
const isRight = (file, bytes) => file.bytes === bytes.length && file.sha256 === factsOf(bytes).sha256;

async function download(name) {
  const url = `https://github.com/spaghettisoft-hq/artificial-light-and-meatballs/releases/download/${list.release}/${name}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
  return Buffer.from(await response.arrayBuffer());
}

if (values.pin) {
  const files = readdirSync(values.pin).filter((name) => name.endsWith(".mp4")).sort().map((name) => ({ name, ...factsOf(readFileSync(join(values.pin, name))) }));
  expectAll(files.map(({ name }) => name), values.pin);
  writeFileSync(LIST, `${JSON.stringify({ ...list, files }, null, 2)}\n`);
  console.log(`media.json has ${files.length} clips.`);
} else {
  expectAll(list.files.map(({ name }) => name), "media.json");
  mkdirSync(FOLDER, { recursive: true });
  for (const file of list.files) {
    const path = join(FOLDER, file.name);
    if (existsSync(path) && isRight(file, readFileSync(path))) continue;
    const bytes = values.from ? readFileSync(join(values.from, file.name)) : await download(file.name);
    if (!isRight(file, bytes)) throw new Error(`${file.name} isn't the clip that media.json names.`);
    // Under its own name only once it is whole.
    writeFileSync(`${path}.part`, bytes);
    renameSync(`${path}.part`, path);
    console.log(`${file.name}, ${(file.bytes / 1e6).toFixed(1)} MB`);
  }
}
