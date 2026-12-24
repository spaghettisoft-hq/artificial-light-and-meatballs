import { createHash } from "node:crypto";
import { constants, createReadStream, createWriteStream, readFileSync, statSync } from "node:fs";
import { chmod, copyFile, link, lstat, mkdir, readFile, realpath, stat, statfs, utimes, writeFile } from "node:fs/promises";
import { dirname, join, resolve, sep } from "node:path";
import { Readable, Transform } from "node:stream";
import { pipeline } from "node:stream/promises";
import type { ReadableStream } from "node:stream/web";
import * as z from "zod/mini";
import { renameWithRetry, rmWithRetry } from "../process.ts";
import { type Archive, type CatalogEntry, type Download, isSafeAddress, type LocalFile, type ToolFile } from "./catalog.ts";
import { ToolsError, toolsFolder } from "./folder.ts";
import { runProgram } from "./program.ts";

const RECEIPT = "receipt.json";
/** What stays free on the disk after an install, so the computer keeps working. */
const SPARE_BYTES = 200_000_000;
const MOST_REDIRECTS = 5;

/** Says what was checked when it was installed. Without one a folder counts as unfinished. */
const receipt = z.object({
  version: z.literal(1),
  /** The checksums of what it was made from. */
  from: z.array(z.string()),
  files: z.array(z.object({ path: z.string(), bytes: z.number() })),
  installedAt: z.string(),
});

export type Progress = {
  /** The entry that is being installed. */
  id: string;
  doneBytes: number;
  /** Missing when an address somebody added doesn't say how much there is. */
  totalBytes?: number;
};

export type InstallOptions = {
  folder?: string | undefined;
  /** What has come so far stays, and the next try carries on from there. */
  signal?: AbortSignal | undefined;
  onProgress?: ((progress: Progress) => void) | undefined;
  /** For a test: how much room the disk with this folder has. */
  freeBytes?: (folder: string) => Promise<number>;
};

// ---------------------------------------------------------------------------------------------
// What is here
// ---------------------------------------------------------------------------------------------

/** The folder an entry is in, or nothing when it isn't installed. It reads the receipt and no model, so it is quick. */
export async function findInstalled(entry: CatalogEntry, folder?: string): Promise<string | undefined> {
  return findInstalledNow(entry, folder);
}

/** The same, for a caller that can't wait. */
export function findInstalledNow(entry: CatalogEntry, folder = toolsFolder()): string | undefined {
  const home = join(folder, entry.id, entry.version);
  // The system's own voices have nothing to install.
  if (entry.files.length === 0) return home;
  try {
    const { from, files } = receipt.parse(JSON.parse(readFileSync(join(home, RECEIPT), "utf8")));
    if (from.length !== entry.files.length || entry.files.some((file, index) => checksumOf(file) !== from[index])) return undefined;
    const bytes = new Map(files.map((file) => [file.path, file.bytes]));
    for (const path of entry.files.flatMap(pathsOf)) if (statSync(join(home, path)).size !== bytes.get(path)) return undefined;
    return home;
  } catch {
    return undefined;
  }
}

/** An entry and what it needs, with what it needs first. */
export function withNeeds(entry: CatalogEntry, entries: readonly CatalogEntry[]): CatalogEntry[] {
  const needs = entry.requires.map((id) => {
    const found = entries.find((one) => one.id === id);
    if (!found) throw new ToolsError(`${entry.name} needs ${id}, and this computer can't use that.`);
    return found;
  });
  return [...needs, entry];
}

/** A file somebody added has no checksum of its own. A new version of it needs a new `version`. */
const checksumOf = (file: ToolFile): string => file.sha256 ?? ("file" in file ? file.file : "");
const pathsOf = (file: ToolFile): string[] => ("take" in file ? Object.values(file.take) : [file.path]);

// ---------------------------------------------------------------------------------------------
// Installing
// ---------------------------------------------------------------------------------------------

/**
 * Puts an entry in its folder and returns that folder. Everything is checked before any of it gets there, and it
 * gets there in one step. So a folder with a receipt is whole, and a failed update leaves the version before it alone.
 */
export async function install(entry: CatalogEntry, options: InstallOptions = {}): Promise<string> {
  const { folder = toolsFolder(), signal } = options;
  signal?.throwIfAborted();
  const here = await findInstalled(entry, folder);
  if (here) return here;
  // Neither has an @ in it, so no two entries share a name.
  const name = `${entry.id}@${entry.version}`;
  const downloads = join(folder, ".downloads");
  await mkdir(downloads, { recursive: true });
  return alone(join(downloads, `${name}.lock`), entry.name, async () => {
    // Somebody else may have finished it a moment ago.
    const ready = await findInstalled(entry, folder);
    if (ready) return ready;
    const parts = entry.files.flatMap((file) => ("url" in file ? [{ file, part: join(downloads, `${name}-${file.sha256}.part`) }] : []));
    await checkRoom(entry, parts, { ...options, folder });
    await downloadAll(entry, parts, options);

    const staging = join(folder, ".staging", name);
    await rmWithRetry(staging, { recursive: true });
    await mkdir(staging, { recursive: true });
    try {
      for (const { file, part } of parts) {
        if ("take" in file) await unpack(file, part, staging, signal);
        else await place(part, staging, file.path);
      }
      for (const file of entry.files) if ("file" in file) await copyOwn(file, inside(staging, file.path), signal);
      await writeReceipt(entry, staging);
      signal?.throwIfAborted();
      const home = join(folder, entry.id, entry.version);
      await swap(staging, home);
      return home;
    } finally {
      await rmWithRetry(staging, { recursive: true });
    }
  });
}

type Part = { file: Download; part: string };

async function checkRoom(entry: CatalogEntry, parts: readonly Part[], { folder, freeBytes = freeOn }: InstallOptions & { folder: string }): Promise<void> {
  let needed = SPARE_BYTES;
  for (const { file, part } of parts) needed += Math.max(0, (file.bytes ?? 0) - (await sizeOf(part))) + ("take" in file ? file.unpackedBytes : 0);
  for (const file of entry.files) if ("file" in file) needed += await sizeOf(file.file);
  const free = await freeBytes(folder);
  if (free < needed) throw new ToolsError(`There isn't enough room for ${entry.name}. It needs ${gigabytes(needed)} and the disk has ${gigabytes(free)}.`);
}

const gigabytes = (bytes: number): string => `${(bytes / 1e9).toFixed(1)} GB`;

async function freeOn(folder: string): Promise<number> {
  const { bavail, bsize } = await statfs(folder);
  return bavail * bsize;
}

async function downloadAll(entry: CatalogEntry, parts: readonly Part[], { signal, onProgress }: InstallOptions): Promise<void> {
  const totalBytes = parts.every(({ file }) => file.bytes !== undefined) ? entry.size : undefined;
  let before = 0;
  for (const { file, part } of parts) {
    const tell = (bytes: number): void => onProgress?.({ id: entry.id, doneBytes: before + bytes, ...(totalBytes !== undefined && { totalBytes }) });
    await download(entry.name, file, part, tell, signal);
    before += await sizeOf(part);
  }
}

/** Brings a file here, from where an earlier try stopped, and checks it. One that is wrong is thrown away. */
async function download(name: string, { url, bytes, sha256 }: Download, part: string, tell: (bytes: number) => void, signal: AbortSignal | undefined): Promise<void> {
  let have = await sizeOf(part);
  tell(have);
  // Without a known length only its checksum tells whether it is whole.
  const isWhole = bytes === undefined ? have > 0 && (await checksum(part, signal)) === sha256 : have === bytes;
  if (!isWhole) {
    // One that is too long can't be finished.
    const ask = (from: number): Promise<Response> =>
      fetchSafely(name, url, { "accept-encoding": "identity", ...(from > 0 && { range: `bytes=${from}-` }) }, signal);
    try {
      let response = await ask(bytes !== undefined && have > bytes ? 0 : have);
      if (response.status === 416) {
        await response.body?.cancel();
        response = await ask(0);
      }
      const goesOn = response.status === 206 && response.headers.get("content-range")?.startsWith(`bytes ${have}-`);
      if (!response.body || !(goesOn || response.status === 200)) {
        await response.body?.cancel();
        throw new ToolsError(`${name} didn't download. ${new URL(url).host} answered with ${response.status}.`);
      }
      if (!goesOn) have = 0;
      const count = new Transform({
        transform(chunk: Buffer, _encoding, done) {
          have += chunk.length;
          if (bytes !== undefined && have > bytes) return done(new WrongFile());
          tell(have);
          done(null, chunk);
        },
      });
      await pipeline(Readable.fromWeb(response.body as ReadableStream), count, createWriteStream(part, { flags: goesOn ? "a" : "w" }), { signal });
    } catch (error) {
      signal?.throwIfAborted();
      if (error instanceof ToolsError) throw error;
      if (!(error instanceof WrongFile)) throw new ToolsError(`${name} stopped downloading. Try again, and it carries on from there.`, { cause: error });
    }
  }
  const isRight = (bytes === undefined || have === bytes) && (await checksum(part, signal)) === sha256;
  if (isRight) return;
  await rmWithRetry(part);
  throw new ToolsError(`${name} isn't what ALM expected from ${new URL(url).host}, so it was thrown away.`);
}

/** Follows redirects itself, so that none of them leads to an address that the catalog wouldn't take. */
async function fetchSafely(name: string, url: string, headers: Record<string, string>, signal: AbortSignal | undefined): Promise<Response> {
  let address = url;
  for (let hops = 0; hops <= MOST_REDIRECTS; hops++) {
    if (!isSafeAddress(address)) throw new ToolsError(`${name} didn't download. ${new URL(url).host} led to an address that isn't safe.`);
    const response = await fetch(address, { headers, redirect: "manual", signal: signal ?? null });
    const next = [301, 302, 303, 307, 308].includes(response.status) ? response.headers.get("location") : null;
    if (next === null) return response;
    await response.body?.cancel();
    address = URL.parse(next, address)?.href ?? "";
  }
  throw new ToolsError(`${name} didn't download. ${new URL(url).host} redirected too many times.`);
}

/** There is more of it than there should be. */
class WrongFile extends Error {}

/** Takes the wanted files out of an archive. The system's own `tar` reads each kind the catalog has on that system. */
async function unpack({ take }: Archive, archive: string, target: string, signal: AbortSignal | undefined): Promise<void> {
  const unpacked = join(target, ".unpacked");
  await mkdir(unpacked);
  // Windows has one that reads zips. Git brings another that doesn't, and it may come first on the `PATH`.
  const tar = process.platform === "win32" ? join(process.env.SystemRoot || "C:\\Windows", "System32", "tar.exe") : "tar";
  await runProgram(tar, ["-xf", archive, "-C", unpacked, "--", ...Object.keys(take)], { signal });
  const box = await realpath(unpacked);
  for (const [member, path] of Object.entries(take)) {
    const from = join(unpacked, member);
    // A link in an archive can lead anywhere, and so can a folder on the way to a file.
    if (!(await lstat(from)).isFile() || !(await realpath(from)).startsWith(box + sep)) throw new ToolsError(`${member} in the archive isn't a plain file.`);
    await place(from, target, path);
  }
  await rmWithRetry(unpacked, { recursive: true });
  await rmWithRetry(archive);
}

async function place(from: string, folder: string, path: string): Promise<void> {
  const to = inside(folder, path);
  await mkdir(dirname(to), { recursive: true });
  await renameWithRetry(from, to);
}

/** A path in a folder, and never one outside it. */
function inside(folder: string, path: string): string {
  const full = resolve(folder, path);
  if (!full.startsWith(resolve(folder) + sep)) throw new ToolsError(`${path} isn't inside its own folder.`);
  return full;
}

/** Copies a file that is on this computer already. On most disks that takes no room. */
async function copyOwn({ file, sha256 }: LocalFile, target: string, signal: AbortSignal | undefined): Promise<void> {
  await mkdir(dirname(target), { recursive: true });
  await copyFile(file, target, constants.COPYFILE_FICLONE).catch((cause: unknown) => {
    throw new ToolsError(`${file} can't be read.`, { cause });
  });
  if (sha256 && (await checksum(target, signal)) !== sha256) throw new ToolsError(`${file} doesn't have the checksum it should.`);
}

async function writeReceipt(entry: CatalogEntry, staging: string): Promise<void> {
  const files: z.infer<typeof receipt>["files"] = [];
  for (const path of entry.files.flatMap(pathsOf)) {
    if (entry.kind === "tool") await chmod(join(staging, path), 0o755);
    files.push({ path, bytes: (await stat(join(staging, path))).size });
  }
  const written: z.infer<typeof receipt> = { version: 1, from: entry.files.map(checksumOf), files, installedAt: new Date().toISOString() };
  await writeFile(join(staging, RECEIPT), `${JSON.stringify(written, null, 2)}\n`);
}

/** Whatever is there already has no good receipt. It still goes back if the new one can't take its place. */
async function swap(staging: string, home: string): Promise<void> {
  const old = `${staging}.old`;
  await rmWithRetry(old, { recursive: true });
  await mkdir(dirname(home), { recursive: true });
  const had = await renameWithRetry(home, old).then(() => true, () => false);
  try {
    await renameWithRetry(staging, home);
  } catch (error) {
    if (had) await renameWithRetry(old, home);
    throw error;
  }
  await rmWithRetry(old, { recursive: true });
}

// ---------------------------------------------------------------------------------------------
// One at a time
// ---------------------------------------------------------------------------------------------

const BEAT_MS = 5_000;
const STALE_MS = 30_000;

/** Two programs would write into the same file. The lock of one that crashed goes stale. */
async function alone<T>(lock: string, name: string, work: () => Promise<T>): Promise<T> {
  const mine = `${lock}.${crypto.randomUUID()}`;
  await writeFile(mine, String(process.pid));
  try {
    // A link is there with its text or not at all.
    while (!(await link(mine, lock).then(() => true, (error: NodeJS.ErrnoException) => isTaken(error)))) {
      if (await isHeld(lock)) throw new ToolsError(`${name} is already being installed.`);
      await rmWithRetry(lock);
    }
  } finally {
    await rmWithRetry(mine);
  }
  const beat = setInterval(() => {
    const now = new Date();
    utimes(lock, now, now).catch(() => undefined);
  }, BEAT_MS);
  try {
    return await work();
  } finally {
    clearInterval(beat);
    await rmWithRetry(lock);
  }
}

function isTaken(error: NodeJS.ErrnoException): false {
  if (error.code === "EEXIST") return false;
  throw error;
}

async function isHeld(lock: string): Promise<boolean> {
  try {
    if (Date.now() - (await stat(lock)).mtimeMs > STALE_MS) return false;
    const pid = Number(await readFile(lock, "utf8"));
    // Zero and less stand for whole groups of programs, and ALM's own is always there.
    if (!Number.isInteger(pid) || pid <= 0) return false;
    process.kill(pid, 0);
    return true;
  } catch (error) {
    // Somebody else's program can't be signalled, but it is there.
    return (error as NodeJS.ErrnoException).code === "EPERM";
  }
}

// ---------------------------------------------------------------------------------------------
// Files
// ---------------------------------------------------------------------------------------------

const sizeOf = (path: string): Promise<number> => stat(path).then(({ size }) => size, () => 0);

async function checksum(path: string, signal: AbortSignal | undefined): Promise<string> {
  const hash = createHash("sha256");
  await pipeline(createReadStream(path), hash, { signal });
  return hash.digest("hex");
}
