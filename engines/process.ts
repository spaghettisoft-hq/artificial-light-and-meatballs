// Starting programs, stopping them with everything they started, and moving files, the same way on every system.
import { type ChildProcess, type ChildProcessWithoutNullStreams, spawn, type SpawnOptions } from "node:child_process";
import { accessSync, constants, readFileSync, statSync } from "node:fs";
import { rename, rm } from "node:fs/promises";
import { posix, win32 } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { type Env, readEnv } from "./paths.ts";

/** What finding a program asks of the disk, so a test can be a Windows machine. */
export type Disk = { canRun: (path: string) => boolean; read: (path: string) => string };

export const realDisk: Disk = {
  canRun(path) {
    try {
      accessSync(path, constants.X_OK);
      return statSync(path).isFile();
    } catch {
      return false;
    }
  },
  read: (path) => readFileSync(path, "utf8"),
};

type Where = { env?: Env; platform?: NodeJS.Platform; disk?: Disk };
export type Command = { command: string; args: readonly string[] };

/** `ffmpeg` is `ffmpeg.exe` on Windows. */
export const programName = (name: string, platform: NodeJS.Platform = process.platform): string =>
  platform === "win32" && !win32.extname(name) ? `${name}.exe` : name;

/** The full path of a program on the `PATH`, or nothing when it isn't there. */
export function findOnPath(name: string, { env = process.env, platform = process.platform, disk = realDisk }: Where = {}): string | undefined {
  return pathFolders(env, platform).map((folder) => pathOf(platform).join(folder, programName(name, platform))).find(disk.canRun);
}

const pathOf = (platform: NodeJS.Platform): typeof posix => (platform === "win32" ? win32 : posix);

function pathFolders(env: Env, platform: NodeJS.Platform): string[] {
  const { delimiter, isAbsolute } = pathOf(platform);
  return (readEnv(env, "PATH", platform) ?? "").split(delimiter).map((folder) => (platform === "win32" ? folder.replaceAll('"', "") : folder)).filter(isAbsolute);
}

/**
 * What to start for a command somebody would type. npm installs a `.cmd` file on Windows, which only a shell can
 * run, and a shell would read the arguments as its own language. So this finds the program behind that file. What it
 * can't find stays as it is, and starting it fails with `ENOENT` as it does anywhere.
 */
export function resolveCliCommand({ command, args }: Command, { env = process.env, platform = process.platform, disk = realDisk }: Where = {}): Command {
  if (platform !== "win32") return { command, args };
  const isPath = /[\\/]/.test(command);
  const places = isPath ? [command] : pathFolders(env, platform).map((folder) => win32.join(folder, command));
  for (const place of places) {
    const files = win32.extname(place) ? [place] : [`${place}.exe`, `${place}.cmd`];
    for (const file of files) {
      if (!disk.canRun(file)) continue;
      const program = /\.(cmd|bat)$/i.test(file) ? behindShim(file, disk) : file;
      if (!program) continue;
      return isScript(program) ? { command: process.execPath, args: [program, ...args] } : { command: program, args };
    }
  }
  return { command, args };
}

const isScript = (path: string): boolean => /\.[cm]?js$/i.test(path);

/** npm, pnpm and Yarn all end their file with the program, by its path from there, and `%*` for the arguments. */
function behindShim(shim: string, disk: Disk): string | undefined {
  const target = /"%(?:~dp0|dp0%)\\?([^"%]+)"\s+%\*/i.exec(disk.read(shim))?.[1];
  const program = target && win32.join(win32.dirname(shim), target);
  return program && (isScript(program) || /\.exe$/i.test(program)) && disk.canRun(program) ? program : undefined;
}

/** Windows takes 32,767 characters, all arguments together. */
const MOST_COMMAND_LINE = 32_000;

/** It was never started. `message` is a plain sentence. */
export class CommandTooLong extends Error {
  override name = "CommandTooLong";
}

/** Windows takes a command as one line of limited length, and its own error doesn't say that this was the trouble. */
export function checkCommandLength({ command, args }: Command, platform: NodeJS.Platform = process.platform): void {
  if (platform !== "win32") return;
  // Quotes and the backslashes around them are written twice.
  const length = [command, ...args].reduce((sum, part) => sum + part.length + (part.match(/["\\]/g)?.length ?? 0) + 3, 0);
  if (length <= MOST_COMMAND_LINE) return;
  const name = win32.basename(command === process.execPath ? (args[0] ?? command) : command).replace(/\.\w+$/, "");
  throw new CommandTooLong(`This is too long to hand to ${name} on Windows: ${length} characters, and ${MOST_COMMAND_LINE} fit. Shorten the text and try again.`);
}

type Spawn = Command & {
  /** Gives it a process group of its own, so `killTree` reaches everything it starts. Windows needs none for that. */
  group?: boolean;
} & Omit<SpawnOptions, "shell" | "detached" | "windowsHide" | "windowsVerbatimArguments" | "argv0">;

type Watcher = (child: ChildProcess, group: boolean) => void;
let watcher: Watcher | undefined;

/** Tells `watch` about every program that starts from now on, and whether it leads a group. There is one watcher. */
export function watchPrograms(watch: Watcher | undefined): void {
  watcher = watch;
}

/** For a program that was started without `spawnSafe`. */
export function tellWatcher(child: ChildProcess, group = false): void {
  // Without a number it never started.
  if (watcher && child.pid) watcher(child, group);
}

/** Whether anybody is left in a program's group, also after the program itself has ended. Windows has no groups. */
export function isGroupLeft(pid: number): boolean {
  if (process.platform === "win32") return false;
  try {
    return process.kill(-pid, 0);
  } catch (error) {
    // See `signal`.
    return error instanceof Error && "code" in error && error.code === "EPERM";
  }
}

/** Starts a program, never through a shell and never with a console window. */
export function spawnSafe(start: Spawn & { stdio: ["pipe", "pipe", "pipe"] }): ChildProcessWithoutNullStreams;
export function spawnSafe(start: Spawn): ChildProcess;
export function spawnSafe({ command, args, group = false, ...options }: Spawn): ChildProcess {
  const real = resolveCliCommand({ command, args }, { env: options.env ?? process.env });
  checkCommandLength(real);
  // On Windows a detached program has no console, so each one it starts would open a window of its own.
  const child = spawn(real.command, real.args, { ...options, shell: false, windowsHide: true, detached: group && process.platform !== "win32" });
  tellWatcher(child, group);
  return child;
}

type Kill = {
  /** How long they may take to finish by themselves. With 0 they aren't asked. Windows never asks. */
  graceMs?: number;
  platform?: NodeJS.Platform;
  env?: Env;
};

/** After a SIGKILL only the system is left to wait for. */
const SURELY_GONE_MS = 2_000;
const LOOK_MS = 20;

/**
 * Stops a program and everything it started. It resolves once they are gone and never rejects. On Unix that takes
 * `group` in `spawnSafe`. Without it only the program itself is stopped.
 */
export async function killTree(target: ChildProcess | number, { graceMs = 2_000, platform = process.platform, env = process.env }: Kill = {}): Promise<void> {
  const pid = typeof target === "number" ? target : target.pid;
  // 0 and 1 stand for this very group and for everybody.
  if (pid === undefined || !Number.isInteger(pid) || pid <= 1) return;
  if (platform === "win32") await killOnWindows(target, pid, env);
  else await killOnUnix(target, pid, graceMs);
  if (typeof target === "number") return;
  // Something that got away may still hold these open, and then nobody would ever hear that the program closed.
  for (const stream of target.stdio ?? []) stream?.destroy();
}

async function killOnUnix(target: ChildProcess | number, pid: number, graceMs: number): Promise<void> {
  const isGone = async (withinMs: number): Promise<boolean> => {
    for (const end = performance.now() + withinMs; signal(target, pid, 0); await sleep(LOOK_MS)) if (performance.now() >= end) return false;
    return true;
  };
  if (graceMs > 0) {
    if (!signal(target, pid, "SIGTERM") || (await isGone(graceMs))) return;
  }
  if (signal(target, pid, "SIGKILL")) await isGone(SURELY_GONE_MS);
}

/** Signals the group, or only the program when it leads none. Says whether anybody was there. */
function signal(target: ChildProcess | number, pid: number, how: NodeJS.Signals | 0): boolean {
  try {
    return process.kill(-pid, how);
  } catch (error) {
    // A Mac says this about a group that is still on its way out. Its programs can't be signalled any more, but they aren't gone yet.
    if (error instanceof Error && "code" in error && error.code === "EPERM") return true;
    return signalOne(target, how);
  }
}

function signalOne(target: ChildProcess | number, how: NodeJS.Signals | 0): boolean {
  try {
    if (typeof target === "number") return process.kill(target, how);
    // Once it has ended, its number may belong to somebody else.
    return isRunning(target) && target.kill(how);
  } catch {
    return false;
  }
}

const isRunning = (child: ChildProcess): boolean => child.exitCode === null && child.signalCode === null;

const TASKKILL_MS = 10_000;

async function killOnWindows(target: ChildProcess | number, pid: number, env: Env): Promise<void> {
  if (typeof target !== "number" && !isRunning(target)) return;
  const taskkill = win32.join(readEnv(env, "SystemRoot", "win32") ?? "C:\\Windows", "System32", "taskkill.exe");
  const didIt = await new Promise<boolean>((resolve) => {
    const killer = spawn(taskkill, ["/PID", String(pid), "/T", "/F"], { stdio: "ignore", windowsHide: true });
    const limit = setTimeout(() => {
      killer.kill();
      resolve(false);
    }, TASKKILL_MS);
    const end = (ok: boolean): void => {
      clearTimeout(limit);
      resolve(ok);
    };
    killer.once("error", () => end(false));
    killer.once("close", (code) => end(code === 0));
  });
  // It also fails when the program ended a moment ago. Then this finds nobody.
  if (!didIt) signalOne(target, "SIGKILL");
}

/** Ends this very program at once, and with it everything it started when it leads a group. */
export function endOwnGroup(): void {
  try {
    if (process.platform !== "win32") process.kill(-process.pid, "SIGKILL");
  } catch {
    // It leads none.
  }
  process.kill(process.pid, "SIGKILL");
}

/** What a tool needs to find itself, its sign-in and its files. Nothing else gets through, so no metered API key does. */
const PASSED_ON = ["HOME", "CLAUDE_CONFIG_DIR", "USER", "LOGNAME", "PATH", "SHELL", "TMPDIR", "LANG", "LC_ALL", "TERM"];
const PASSED_ON_WINDOWS = [
  "SystemRoot", "ComSpec", "PATHEXT", "USERPROFILE", "APPDATA", "LOCALAPPDATA", "TEMP", "TMP", "ProgramFiles", "ProgramFiles(x86)",
].map((name) => name.toUpperCase());
/** Where the XDG folders are, and what a sign-in needs to reach the keyring or open a browser. */
const PASSED_ON_LINUX = [
  "XDG_CONFIG_HOME", "XDG_DATA_HOME", "XDG_CACHE_HOME", "XDG_STATE_HOME", "XDG_RUNTIME_DIR", "XDG_CONFIG_DIRS", "XDG_DATA_DIRS",
  "XDG_CURRENT_DESKTOP", "XDG_SESSION_TYPE", "DBUS_SESSION_BUS_ADDRESS", "DISPLAY", "WAYLAND_DISPLAY",
];

/** The part of the environment that a tool from somebody else gets. */
export function passedOn(env: Env = process.env, platform: NodeJS.Platform = process.platform): Record<string, string> {
  const isKept = (name: string): boolean => {
    if (platform === "win32") return PASSED_ON.includes(name.toUpperCase()) || PASSED_ON_WINDOWS.includes(name.toUpperCase());
    return PASSED_ON.includes(name) || (platform === "linux" && PASSED_ON_LINUX.includes(name));
  };
  return Object.fromEntries(Object.entries(env).flatMap(([name, value]) => (value && isKept(name) ? [[name, value]] : [])));
}

/** What Windows says while a virus scanner, a search index or a player has a file open. It passes in a moment. */
const LOCKED = new Set(["EPERM", "EACCES", "EBUSY", "ENOTEMPTY"]);
const TRIES = 8;

type Retry = { platform?: NodeJS.Platform; waitMs?: number };

/** Elsewhere these errors mean what they say, so nobody waits for them. */
async function whileLocked<T>(work: () => Promise<T>, { platform = process.platform, waitMs = 50 }: Retry): Promise<T> {
  for (let tries = 1; ; tries++) {
    try {
      return await work();
    } catch (error) {
      const code = error instanceof Error && "code" in error ? String(error.code) : "";
      if (platform !== "win32" || tries === TRIES || !LOCKED.has(code)) throw error;
      await sleep(waitMs * tries);
    }
  }
}

/** Moves a file over another one in one step. */
export function renameWithRetry(from: string, to: string, { move = rename, ...retry }: Retry & { move?: typeof rename } = {}): Promise<void> {
  return whileLocked(() => move(from, to), retry);
}

/** Removes a file, or a folder with `recursive`. One that isn't there is fine. */
export function rmWithRetry(path: string, { recursive = false, remove = rm, ...retry }: Retry & { recursive?: boolean; remove?: typeof rm } = {}): Promise<void> {
  // Node only counts its own tries for folders.
  return whileLocked(() => remove(path, { force: true, recursive, ...(recursive && { maxRetries: 3 }) }), retry);
}
