import assert from "node:assert/strict";
import { once } from "node:events";
import { chmod, mkdir, readFile, rename, rm, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { appPaths, type Env } from "../paths.ts";
import {
  checkCommandLength, CommandTooLong, type Disk, findOnPath, killTree, passedOn, programName, renameWithRetry, resolveCliCommand, rmWithRetry, spawnSafe,
} from "../process.ts";
import { run, type RunOptions } from "../tool.ts";
import { isInstalled, type KOKORO } from "../voice/model.ts";
import { scratch } from "./helpers.ts";

const folder = await scratch();
const notOnWindows = process.platform === "win32" && "Windows has no signals to ignore, and no scripts to stand in for its programs.";

function isAlive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

async function until(isTrue: () => boolean): Promise<void> {
  for (const end = performance.now() + 5_000; !isTrue(); await sleep(20)) assert(performance.now() < end, "It took too long.");
}

/** A program that starts one that starts another. The last one holds the output open, and says all three numbers. */
const FAMILY = `
  const { spawn } = require("node:child_process");
  const depth = Number(process.argv[1]);
  const pids = [...process.argv.slice(3), process.pid];
  if (process.argv[2] === "stubborn") process.on("SIGTERM", () => {});
  if (depth > 0) spawn(process.execPath, ["-e", process.env.FAMILY, depth - 1, process.argv[2], ...pids], { stdio: "inherit" });
  else console.log(JSON.stringify(pids.map(Number)));
  if (process.argv[2] === "leaves" && depth === 2) setTimeout(() => process.exit(), 300);
  setInterval(() => {}, 1000);
`;

async function family(kind: "polite" | "stubborn" | "leaves") {
  const child = spawnSafe({ command: process.execPath, args: ["-e", FAMILY, "2", kind], group: true, env: { ...process.env, FAMILY }, stdio: ["pipe", "pipe", "pipe"] });
  const [said] = (await once(child.stdout, "data")) as [Buffer];
  const pids = JSON.parse(said.toString()) as number[];
  assert.equal(pids.length, 3);
  assert.equal(pids[0], child.pid);
  assert(pids.every(isAlive), "All three are at work.");
  return { child, pids, closed: once(child, "close") };
}

describe("stopping a program", () => {
  it("stops everything it started", async () => {
    const { child, pids, closed } = await family("polite");
    await killTree(child);
    await closed;
    await until(() => !pids.some(isAlive));
  });

  it("knows it by its number alone", async () => {
    const { pids, closed } = await family("polite");
    await killTree(pids[0]!);
    await closed;
    await until(() => !pids.some(isAlive));
  });

  it("doesn't take no for an answer", { skip: notOnWindows }, async () => {
    const { child, pids, closed } = await family("stubborn");
    const started = performance.now();
    await killTree(child, { graceMs: 300 });
    assert(performance.now() - started >= 300, "They had time to finish.");
    await closed;
    await until(() => !pids.some(isAlive));
  });

  it("finds what a program left behind when it ended first", { skip: notOnWindows }, async () => {
    const { child, pids, closed } = await family("leaves");
    await until(() => child.exitCode !== null);
    assert(isAlive(pids[2]!), "The last one goes on.");
    await killTree(child, { graceMs: 0 });
    await closed;
    await until(() => !pids.some(isAlive));
  });

  it("stops one that leads no group", async () => {
    const child = spawnSafe({ command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"], stdio: "ignore" });
    const closed = once(child, "close");
    await killTree(child);
    await closed;
    await killTree(child);
    await killTree(child.pid!);
  });

  it("never signals everybody", async () => {
    for (const pid of [0, 1, -1, Number.NaN]) await killTree(pid);
    const failed = spawnSafe({ command: join(folder, "nobody"), args: [], stdio: "ignore" });
    const [error] = await once(failed, "error");
    assert.equal(error.code, "ENOENT");
    await killTree(failed);
  });

  it("asks taskkill on Windows, and doesn't hang when that fails", { skip: notOnWindows }, async (test) => {
    // Elsewhere a backslash is a letter like any other, so this is one program with a long name on the PATH.
    const root = "Windows";
    const taskkill = join(folder, `${root}\\System32\\taskkill.exe`);
    const before = process.env.PATH;
    process.env.PATH = `${folder}:${before}`;
    test.after(() => (process.env.PATH = before));
    const kill = async (script: string) => {
      await writeFile(taskkill, `#!/bin/sh\necho "$@" > "${folder}/asked"\n${script}\n`);
      await chmod(taskkill, 0o755);
      const child = spawnSafe({ command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"], stdio: ["pipe", "pipe", "pipe"] });
      const closed = once(child, "close");
      await killTree(child, { platform: "win32", env: { SYSTEMROOT: root } });
      await closed;
      assert.equal((await readFile(join(folder, "asked"), "utf8")).trim(), `/PID ${child.pid} /T /F`);
    };
    await kill('kill -9 "$2"');
    await kill("exit 128");
    await rm(taskkill);
    const child = spawnSafe({ command: process.execPath, args: ["-e", "setInterval(() => {}, 1000)"], stdio: "ignore" });
    const closed = once(child, "close");
    await killTree(child, { platform: "win32", env: { SystemRoot: root } });
    await closed;
  });
});

describe("running a tool to its end", () => {
  /** It says its number, and stays until it is stopped. */
  const STAYS = ["-e", "console.log(process.pid); process.stdin.resume(); setInterval(() => {}, 1000)"];
  /** Runs it until it is at work, stops it, and says whether it was still there when `run` gave up. */
  const stopped = async (stop: (pid: number) => void, options: RunOptions, args = STAYS) => {
    let pid = 0;
    const take = (chunk: Buffer): void => {
      pid = Number(chunk.toString());
      stop(pid);
    };
    const error: unknown = await run(process.execPath, args, { ...options, take }).then(() => undefined, (why: unknown) => why);
    assert(pid > 1, "It was at work.");
    return { error, isLeft: isAlive(pid) };
  };

  for (const group of [false, true]) {
    it(`is over only when a cancelled tool is gone${group ? ", with its group" : ""}`, async () => {
      const cancel = new AbortController();
      assert.deepEqual(await stopped(() => cancel.abort("enough"), { signal: cancel.signal, group }), { error: "enough", isLeft: false });
    });

    it(`is over only when the tool is gone after its input failed${group ? ", with its group" : ""}`, async () => {
      const failed = Promise.withResolvers<void>();
      assert.deepEqual(await stopped(() => failed.reject("no more"), { feed: () => failed.promise, group }), { error: "no more", isLeft: false });
    });
  }

  it("is over only when the tool is gone, when cancelling it makes its input fail too", async () => {
    const cancel = new AbortController();
    const feed = () => new Promise<void>((_, reject) => cancel.signal.addEventListener("abort", () => reject("no more")));
    assert.deepEqual(await stopped(() => cancel.abort("enough"), { signal: cancel.signal, feed }), { error: "no more", isLeft: false });
  });

  it("stops what a tool left behind when its input fails after it ended", { skip: notOnWindows }, async () => {
    const failed = Promise.withResolvers<void>();
    const leaves = `const { spawn } = require("node:child_process"); console.log(spawn(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { stdio: "inherit" }).pid); process.exit()`;
    assert.deepEqual(await stopped(() => setTimeout(() => failed.reject("no more"), 200), { feed: () => failed.promise, group: true }, ["-e", leaves]), { error: "no more", isLeft: false });
  });
});

describe("finding a program", () => {
  const npm = "C:\\Users\\Name O'Neil\\AppData\\Roaming\\npm";
  const shim = (target: string) =>
    `@ECHO off\r\nGOTO start\r\n:find_dp0\r\nSET dp0=%~dp0\r\nEXIT /b\r\n:start\r\nSETLOCAL\r\nCALL :find_dp0\r\nIF EXIST "%dp0%\\node.exe" (\r\n  SET "_prog=%dp0%\\node.exe"\r\n)\r\nendLocal & goto #_undefined_# 2>NUL || title %COMSPEC% & "%_prog%"  "%dp0%\\${target}" %*\r\n`;
  const codexJs = `${npm}\\node_modules\\@openai\\codex\\bin\\codex.js`;
  const files: Record<string, string> = {
    [`${npm}\\codex.cmd`]: shim("node_modules\\@openai\\codex\\bin\\codex.js"),
    [codexJs]: "",
    [`${npm}\\claude.cmd`]: `@ECHO off\r\n"%dp0%\\node_modules\\claude\\claude.exe"   %*\r\n`,
    [`${npm}\\node_modules\\claude\\claude.exe`]: "",
    [`${npm}\\pnpm.cmd`]: `@SETLOCAL\r\n@IF EXIST "%~dp0\\node.exe" (\r\n  "%~dp0\\node.exe"  "%~dp0\\..\\store\\tool.mjs" %*\r\n) ELSE (\r\n  node  "%~dp0\\..\\store\\tool.mjs" %*\r\n)`,
    "C:\\Users\\Name O'Neil\\AppData\\Roaming\\store\\tool.mjs": "",
    [`${npm}\\odd.cmd`]: "@echo hello",
    "C:\\Program Files\\Tools\\agy.exe": "",
    "C:\\Program Files\\Tools\\ffmpeg.exe": "",
  };
  const disk: Disk = { canRun: (path) => path in files, read: (path) => files[path] ?? "" };
  const windows = { env: { Path: `relative;"C:\\Program Files\\Tools";${npm}` }, platform: "win32", disk } as const;
  const found = (command: string) => resolveCliCommand({ command, args: ["a & b"] }, windows);

  it("goes past npm's .cmd files to the program behind them", () => {
    assert.deepEqual(found("codex"), { command: process.execPath, args: [codexJs, "a & b"] });
    assert.deepEqual(found(`${npm}\\codex.cmd`), found("codex"));
    assert.deepEqual(found(codexJs), found("codex"));
    assert.deepEqual(found("claude"), { command: `${npm}\\node_modules\\claude\\claude.exe`, args: ["a & b"] });
    assert.deepEqual(found("pnpm"), { command: process.execPath, args: ["C:\\Users\\Name O'Neil\\AppData\\Roaming\\store\\tool.mjs", "a & b"] });
    assert.deepEqual(found("agy"), { command: "C:\\Program Files\\Tools\\agy.exe", args: ["a & b"] });
  });

  it("never falls back to a shell", () => {
    for (const command of ["odd", "missing"]) assert.deepEqual(found(command), { command, args: ["a & b"] });
  });

  it("leaves a command as it is elsewhere", () => {
    assert.deepEqual(resolveCliCommand({ command: "codex", args: ["x"] }, { platform: "linux" }), { command: "codex", args: ["x"] });
  });

  it("adds .exe on Windows only", () => {
    assert.equal(programName("ffmpeg", "win32"), "ffmpeg.exe");
    assert.equal(programName("ffmpeg.exe", "win32"), "ffmpeg.exe");
    assert.equal(programName("ffmpeg", "linux"), "ffmpeg");
    assert.equal(findOnPath("ffmpeg", windows), "C:\\Program Files\\Tools\\ffmpeg.exe");
    assert.equal(findOnPath("ffprobe", windows), undefined);
    const unix = { env: { PATH: "/usr/bin:/opt/my tools" }, platform: "linux", disk: { ...disk, canRun: (path: string) => path === "/opt/my tools/ffmpeg" } } as const;
    assert.equal(findOnPath("ffmpeg", unix), "/opt/my tools/ffmpeg");
  });

  it("says so when Windows can't take a command that long", () => {
    const long = { command: "C:\\Tools\\agy.exe", args: ["-p", "x".repeat(33_000)] };
    assert.throws(() => checkCommandLength(long, "win32"), (error) => error instanceof CommandTooLong && /too long to hand to agy on Windows/.test(error.message));
    assert.throws(() => checkCommandLength({ command: "agy", args: ['"'.repeat(17_000)] }, "win32"), CommandTooLong);
    checkCommandLength({ command: "agy", args: ["x".repeat(30_000)] }, "win32");
    checkCommandLength(long, "darwin");
  });
});

describe("what a tool is told about this machine", () => {
  const keys = { OPENAI_API_KEY: "sk", ANTHROPIC_API_KEY: "sk", GEMINI_API_KEY: "sk", GITHUB_TOKEN: "t", ALM_API: "x", Openai_Api_Key: "sk" };

  it("is what it needs on Windows, however the names are written", () => {
    const needed = {
      Path: "p", SYSTEMROOT: "C:\\Windows", ComSpec: "cmd", PATHEXT: ".EXE", USERPROFILE: "u", APPDATA: "a", LOCALAPPDATA: "l", TEMP: "t", TMP: "t", ProgramFiles: "f", "ProgramFiles(x86)": "g",
    };
    assert.deepEqual(passedOn({ ...needed, ...keys, DISPLAY: ":0" }, "win32"), needed);
  });

  it("is what it needs on Linux and on a Mac", () => {
    const both = { HOME: "/home/alice", PATH: "/bin", LANG: "C" };
    const linux = { XDG_CONFIG_HOME: "/c", XDG_RUNTIME_DIR: "/r", DBUS_SESSION_BUS_ADDRESS: "unix:", DISPLAY: ":0", WAYLAND_DISPLAY: "wayland-1" };
    assert.deepEqual(passedOn({ ...both, ...linux, ...keys, APPDATA: "a" }, "linux"), { ...both, ...linux });
    assert.deepEqual(passedOn({ ...both, ...linux, ...keys }, "darwin"), both);
  });
});

describe("ALM's folders", () => {
  const at = (platform: NodeJS.Platform, home: string, env: Env = {}) => appPaths({ platform, home, env });

  it("are where Windows wants them", () => {
    const home = "C:\\Users\\Name O'Neil";
    const root = `${home}\\AppData\\Local\\spaghettisoft\\alm`;
    const paths = {
      tools: `${root}\\tools`, ffmpeg: `${root}\\tools`, models: `${root}\\models`, data: `${root}\\data`, media: `${root}\\media`, cache: `${root}\\cache`, work: `${root}\\work`, config: `${root}\\config`,
    };
    assert.deepEqual(at("win32", home), paths);
    assert.deepEqual(at("win32", "C:\\else", { LocalAppData: `${home}\\AppData\\Local` }), paths);
  });

  it("are where a Mac wants them", () => {
    const root = "/Users/alice/Library/Application Support/spaghettisoft/alm";
    const { tools, work, cache } = at("darwin", "/Users/alice", { XDG_DATA_HOME: "/x" });
    assert.deepEqual([tools, work, cache], [`${root}/tools`, `${root}/work`, `${root}/cache`]);
  });

  it("follow XDG on Linux", () => {
    const plain = at("linux", "/home/alice");
    assert.deepEqual([plain.work, plain.config, plain.cache], ["/home/alice/.local/share/spaghettisoft/alm/work", "/home/alice/.config/spaghettisoft/alm", "/home/alice/.cache/spaghettisoft/alm"]);
    const moved = at("linux", "/home/alice", { XDG_DATA_HOME: "/my data", XDG_CONFIG_HOME: "/c", XDG_CACHE_HOME: "not/absolute" });
    assert.deepEqual([moved.tools, moved.config, moved.cache], ["/my data/spaghettisoft/alm/tools", "/c/spaghettisoft/alm", plain.cache]);
  });

  it("move when a setting says so, and not when it is empty", () => {
    const env = { ALM_TOOLS_DIR: "/t", ALM_MODEL_DIR: "/m", ALM_WORK_DIR: "/w", ALM_DATA_DIR: "/d", ALM_CACHE_DIR: "/c", ALM_MEDIA_DIR: "/f" };
    const { config: _, ...paths } = at("linux", "/home/alice", env);
    assert.deepEqual(paths, { tools: "/t", ffmpeg: "/t", models: "/m", work: "/w", data: "/d", cache: "/c", media: "/f" });
    assert.equal(at("linux", "/home/alice", { ...env, ALM_FFMPEG_DIR: "/ff" }).ffmpeg, "/ff");
    assert.equal(at("linux", "/home/alice", { ALM_WORK_DIR: "" }).work, "/home/alice/.local/share/spaghettisoft/alm/work");
  });
});

describe("files that somebody has open", () => {
  const locked = (code: string) => Object.assign(new Error(code), { code });
  /** Fails so many times, and then does it. */
  const after = <A extends unknown[]>(times: number, code: string, work: (...args: A) => Promise<void>) => {
    const tries = { count: 0 };
    return { tries, work: async (...args: A) => (tries.count++ < times ? Promise.reject(locked(code)) : work(...args)) };
  };
  const windows = { platform: "win32", waitMs: 1 } as const;

  it("are moved and removed once they are free", async () => {
    const [from, to] = [join(folder, "from it's"), join(folder, "to")];
    await writeFile(from, "new");
    await writeFile(to, "old");
    const moving = after(3, "EPERM", rename);
    await renameWithRetry(from, to, { ...windows, move: moving.work as typeof rename });
    assert.equal(moving.tries.count, 4);
    assert.equal(await readFile(to, "utf8"), "new");
    const removing = after(2, "EBUSY", rm);
    await rmWithRetry(to, { ...windows, remove: removing.work as typeof rm });
    assert.equal(removing.tries.count, 3);
    await assert.rejects(readFile(to), { code: "ENOENT" });
    await rmWithRetry(to);
    await rmWithRetry(join(folder, "nowhere"), { recursive: true });
  });

  it("are given up on in the end, and at once when waiting won't help", async () => {
    const cases = [["EPERM", "win32", 8], ["ENOENT", "win32", 1], ["EPERM", "linux", 1]] as const;
    for (const [code, platform, count] of cases) {
      const { tries, work } = after(100, code, rename);
      await assert.rejects(renameWithRetry("a", "b", { platform, waitMs: 1, move: work as typeof rename }), { code });
      assert.equal(tries.count, count);
    }
  });
});

it("knows whether a model is here without fetching it", async () => {
  const model: typeof KOKORO = { name: "tiny", source: "http://127.0.0.1:1", files: { "a.bin": "ba7816bf8f01cfea414140de5dae2223b00361a396177a9cb410ff61f20015ad" } };
  assert.equal(await isInstalled(model, folder), false);
  await mkdir(join(folder, "tiny"));
  await writeFile(join(folder, "tiny", "a.bin"), "ab");
  assert.equal(await isInstalled(model, folder), false, "Half of it isn't enough.");
  await writeFile(join(folder, "tiny", "a.bin"), "abc");
  assert.equal(await isInstalled(model, folder), true);
});
