#!/usr/bin/env node
// Gives every part of ALM the same version, or says which part has another one.
//
//   node scripts/set-version.mjs 0.2.0-beta.1            writes it everywhere
//   node scripts/set-version.mjs --check 0.2.0-beta.1    changes nothing, and fails when a file disagrees
//
// The lockfiles repeat the version, and a build with `--locked` or `npm ci` wants them to agree, so they count
// too. The crates of the server stay at 0.0.0, because nobody gets them by themselves.
import { readFileSync, realpathSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { fileURLToPath } from "node:url";

const NUMBER = "(?:0|[1-9]\\d*)";
/** `1.2.3` or `1.2.3-beta.4`. The installers and the updater all know how to compare these. */
const VERSION = new RegExp(`^${NUMBER}\\.${NUMBER}\\.${NUMBER}(?:-beta\\.${NUMBER})?$`);

const PACKAGES = ["apps/desktop", "apps/web", "apps/worker", "engines"];
const table = (name) => new RegExp(`^(\\[${name}\\]\\r?\\n(?:(?!\\[).*\\r?\\n)*?version = ")([^"]*)(?=")`, "m");
const TOP = /^( {2}"version": ")([^"]*)(?=")/m;

/** Where the version is. Each pattern finds what is before it, and then the version itself. */
const PLACES = [
  { file: "apps/desktop/src-tauri/tauri.conf.json", pattern: TOP },
  { file: "apps/desktop/src-tauri/Cargo.toml", pattern: table("package") },
  { file: "apps/desktop/src-tauri/Cargo.lock", pattern: /^(name = "alm-desktop"\r?\nversion = ")([^"]*)(?=")/m },
  // The workspace has none today.
  { file: "Cargo.toml", pattern: table("workspace\\.package"), optional: true },
  ...PACKAGES.flatMap((folder) => [
    { file: `${folder}/package.json`, pattern: TOP },
    { file: `${folder}/package-lock.json`, pattern: TOP },
    { file: `${folder}/package-lock.json`, pattern: /^( {4}"": \{\r?\n(?: {6}.*\r?\n)*? {6}"version": ")([^"]*)(?=")/m },
  ]),
];

const demand = (version) => {
  if (!VERSION.test(version)) throw new Error(`${JSON.stringify(version)} is not a version like 1.2.3 or 1.2.3-beta.4.`);
};

function find({ file, pattern, optional }, root) {
  const text = readFileSync(join(root, file), "utf8");
  const match = pattern.exec(text);
  if (!match && !optional) throw new Error(`${file} has no version where one belongs.`);
  return { text, version: match?.[2] };
}

/** One line for each place under `root` that has another version. */
export function disagreements(version, root) {
  demand(version);
  return PLACES.flatMap((place) => {
    const { version: found = version } = find(place, root);
    return found === version ? [] : [`${place.file} has ${found}`];
  });
}

export function setVersion(version, root) {
  demand(version);
  // Everything is looked at before anything is written, so a file that changed its shape leaves no half of a version.
  for (const place of PLACES) find(place, root);
  for (const place of PLACES) {
    const { text } = find(place, root);
    writeFileSync(join(root, place.file), text.replace(place.pattern, (_, before) => before + version));
  }
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  const root = fileURLToPath(new URL("..", import.meta.url));
  const args = process.argv.slice(2);
  const check = args[0] === "--check";
  const [version, ...rest] = check ? args.slice(1) : args;
  try {
    if (!version || rest.length > 0) throw new Error("Usage: node scripts/set-version.mjs [--check] <version>");
    if (!check) setVersion(version, root);
    const wrong = disagreements(version, root);
    if (wrong.length > 0) throw new Error([`Not everything is version ${version}:`, ...wrong.map((line) => `  ${line}`)].join("\n"));
    console.log(`Everything is version ${version}.`);
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
