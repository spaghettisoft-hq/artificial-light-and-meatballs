#!/usr/bin/env node
// Optional onboarding demo clips (.mp4 / .wav). Recordings never go into Git, so they live on a GitHub prerelease
// (`onboarding-media-1`), and `apps/web/src/onboarding/media.json` pins each by byte size and SHA-256.
// Without them the onboarding plays the cleared 16:9 "Are You Eating?" stills in Git.
//
//   node apps/web/src/onboarding/media-sync.mjs                 downloads any missing clips from the release and checks SHA-256
//   node apps/web/src/onboarding/media-sync.mjs --from <dir>    copies them from a local folder instead and checks SHA-256
//   node apps/web/src/onboarding/media-sync.mjs --pin <dir>     writes media.json for the .mp4/.wav files in a folder before publishing
import { createHash, randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { basename, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const REPO = "spaghettisoft-hq/artificial-light-and-meatballs";
const at = (path) => fileURLToPath(new URL(path, import.meta.url));
export const DEFAULT_MANIFEST = at("./media.json");
export const DEFAULT_FOLDER = at("../../public/onboarding-media");

const MIME_BY_EXT = { ".mp4": "video/mp4", ".wav": "audio/wav" };
const SCENE_KEYS = new Set(["call", "launch", "knock"]);
const SAFE_NAME = /^[a-z0-9][a-z0-9._-]*\.(?:mp4|wav)$/;

/** Size and SHA-256 digest of a file's bytes. */
export const factsOf = (bytes) => ({
  bytes: bytes.length,
  sha256: createHash("sha256").update(bytes).digest("hex"),
});

/** Whether bytes match the manifest's pinned size and digest. */
export const isRight = (file, bytes) =>
  file.bytes === bytes.length && file.sha256 === factsOf(bytes).sha256;

/** Infers which "Are You Eating?" scene a clip belongs to from its filename stem (`call.mp4`, `launch-01.mp4`, `knock.mp4`). */
export function sceneKeyOf(name) {
  const stem = basename(name, extname(name)).toLowerCase();
  const prefix = stem.split(/[-_.]/)[0] ?? "";
  if (!SCENE_KEYS.has(prefix)) {
    throw new Error(`${name} must start with a scene key (${[...SCENE_KEYS].join(", ")}).`);
  }
  return prefix;
}

/** Validates manifest entries before any read or write. */
export function parseManifest(raw) {
  const parsed = typeof raw === "string" ? JSON.parse(raw) : raw;
  if (!parsed || typeof parsed.release !== "string" || !parsed.release.trim()) {
    throw new Error("media.json must name a prerelease tag.");
  }
  if (!Array.isArray(parsed.files)) throw new Error("media.json must have a files list.");
  const seen = new Set();
  for (const file of parsed.files) {
    if (typeof file?.name !== "string" || !SAFE_NAME.test(file.name)) {
      throw new Error(`Invalid onboarding media filename: ${String(file?.name)}`);
    }
    if (seen.has(file.name)) {
      throw new Error(`Duplicate onboarding media filename: ${file.name}`);
    }
    seen.add(file.name);
    if (!SCENE_KEYS.has(file.sceneKey)) {
      throw new Error(`Invalid sceneKey for ${file.name}: ${String(file.sceneKey)}`);
    }
    const expectedMime = MIME_BY_EXT[extname(file.name).toLowerCase()];
    if (file.mime !== expectedMime) {
      throw new Error(`Unsupported or mismatched mime for ${file.name}: ${String(file.mime)}`);
    }
    if (!Number.isInteger(file.bytes) || file.bytes <= 0) {
      throw new Error(`Invalid byte count for ${file.name}.`);
    }
    if (typeof file.sha256 !== "string" || !/^[0-9a-f]{64}$/.test(file.sha256)) {
      throw new Error(`Invalid sha256 for ${file.name}.`);
    }
  }
  return parsed;
}

/** Pins all `.mp4`/`.wav` clips in `sourceDir` into `manifestPath` with exact sizes and SHA-256 checksums. */
export function pinMedia({ sourceDir, manifestPath = DEFAULT_MANIFEST }) {
  const current = parseManifest(readFileSync(manifestPath, "utf8"));
  const names = readdirSync(sourceDir)
    .filter((name) => Object.hasOwn(MIME_BY_EXT, extname(name).toLowerCase()))
    .sort();
  const files = names.map((name) => {
    if (!SAFE_NAME.test(name)) {
      throw new Error(`${name} must be lowercase ASCII with no spaces or path separators.`);
    }
    const bytes = readFileSync(join(sourceDir, name));
    if (bytes.length === 0) {
      throw new Error(`${name} is empty and cannot be pinned.`);
    }
    const mime = MIME_BY_EXT[extname(name).toLowerCase()];
    return { name, sceneKey: sceneKeyOf(name), mime, ...factsOf(bytes) };
  });
  const next = parseManifest({ release: current.release, files });
  writeFileSync(manifestPath, `${JSON.stringify(next, null, 2)}\n`);
  return next;
}

/** Fetches or copies all clips named in `manifestPath` into `targetDir`, verifying size and SHA-256 atomically. */
export async function syncMedia({
  manifestPath = DEFAULT_MANIFEST,
  targetDir = DEFAULT_FOLDER,
  fromDir,
  download = defaultDownload,
} = {}) {
  const list = parseManifest(readFileSync(manifestPath, "utf8"));
  if (list.files.length === 0) return { fetched: [], skipped: [] };
  mkdirSync(targetDir, { recursive: true });
  const fetched = [];
  const skipped = [];
  for (const file of list.files) {
    const dest = join(targetDir, file.name);
    if (existsSync(dest) && isRight(file, readFileSync(dest))) {
      skipped.push(file.name);
      continue;
    }
    const bytes = fromDir ? readFileSync(join(fromDir, file.name)) : await download(list.release, file.name);
    if (!isRight(file, bytes)) {
      throw new Error(`${file.name} does not match the size and SHA-256 pinned in media.json.`);
    }
    const temp = `${dest}.${process.pid}.${randomUUID()}.part`;
    try {
      writeFileSync(temp, bytes);
      renameSync(temp, dest);
    } catch (error) {
      rmSync(temp, { force: true });
      throw error;
    }
    fetched.push(file.name);
  }
  return { fetched, skipped };
}

async function defaultDownload(release, name) {
  const url = `https://github.com/${REPO}/releases/download/${release}/${name}`;
  const response = await fetch(url, { signal: AbortSignal.timeout(120_000) });
  if (!response.ok) throw new Error(`${url} answered ${response.status}.`);
  return Buffer.from(await response.arrayBuffer());
}

if (process.argv[1] && fileURLToPath(import.meta.url) === process.argv[1]) {
  const { values } = parseArgs({ options: { from: { type: "string" }, pin: { type: "string" } } });
  if (values.pin) {
    const result = pinMedia({ sourceDir: values.pin });
    console.log(`onboarding media.json pinned ${result.files.length} file(s) for ${result.release}.`);
  } else {
    const result = await syncMedia({ fromDir: values.from });
    console.log(`onboarding media: ${result.fetched.length} fetched, ${result.skipped.length} up to date.`);
  }
}
