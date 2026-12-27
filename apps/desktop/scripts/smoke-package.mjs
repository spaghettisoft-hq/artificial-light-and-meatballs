#!/usr/bin/env node
// Proves that what the installers carry works, and that nothing of it is ever left running. It copies the package into a
// folder with a space and an apostrophe in its name, and runs it there: its own Node, its own worker and the real server.
//
//   node apps/desktop/scripts/prepare-bundle.mjs && node apps/desktop/scripts/smoke-package.mjs [--resources <folder>]
//
// `--resources` is the folder of a built app that has `runtime` and `worker`, such as `ALM.app/Contents/Resources`. The app's
// side is its own code, in the test that `APP` names. FFmpeg is the one that the worker installs from ALM's catalog,
// about 60 to 120 MB, or the one in `ALM_FFMPEG_DIR`. The cards need a Chromium: see `ALM_BROWSER_PATH` in
// apps/worker/README.md. Everything is a throwaway, and no agent or provider can be found from here.
import assert from "node:assert/strict";
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { once } from "node:events";
import { cpSync, mkdirSync, readFileSync, realpathSync, rmSync, statSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { startSigningProxy } from "../../../scripts/signing-proxy.mjs";
import { hashOf, Studio } from "../../../scripts/studio-client.mjs";

const APP = "worker::tests::a_package_runs_until_it_is_told_to_stop";
const isWindows = process.platform === "win32";
/** So many frames that FFmpeg is still at it when somebody looks, and so many that it would be for minutes. */
const [SECONDS, MINUTES] = [24 * 300, 24 * 3600];
const program = (name) => (isWindows ? `${name}.exe` : name);
const repo = fileURLToPath(new URL("../../../", import.meta.url));

// Nothing is made before it runs, so a test can take what it needs from here.
const root = join(realpathSync.native(tmpdir()), `alm-smoke-${randomUUID().slice(0, 6)}`);
const home = join(root, "Ann O'Neil's Studio");
const [resources, films] = [join(home, "resources"), join(home, "films")];
const at = (...path) => join(films, ...path);
const sessionFile = at("data", "session.json");

const cleanups = [];
/** All that the app and its worker were ever seen to start, because a program whose parent has ended is nobody's child. */
const seen = new Map();
let appSaid = "";
if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  const { values: options } = parseArgs({ options: { resources: { type: "string", default: join(repo, "apps/desktop/src-tauri/staged") } } });
  mkdirSync(root, { mode: 0o700 });
  try {
    await smoke(options);
  } catch (error) {
    console.error(`\nWhat the app said:\n${appSaid.slice(-4_000)}\nThe end of the worker's log:\n${read(at("worker.log")).slice(-8_000)}`);
    throw error;
  } finally {
    for (const cleanup of cleanups.reverse()) await cleanup();
    for (const { pid } of left()) endNow(pid);
    rmSync(root, { recursive: true, force: true, maxRetries: 10, retryDelay: 200 });
  }
}

async function smoke(options) {
  const server = built(repo, ["build", "--package", "alm-api"], "alm-api");
  const app = built(join(repo, "apps/desktop/src-tauri"), ["test", "--no-run"], "alm");
  for (const part of ["runtime", "worker"]) cpSync(join(resolve(options.resources), part), join(resources, part), { recursive: true });
  for (const folder of ["data", "media", "home"]) mkdirSync(at(folder), { recursive: true });

  const native = 'await import("onnxruntime-node"); await (await import("@fugood/whisper.node")).loadWhisperModule(); if (typeof (await import("webgpu")).create !== "function") throw new Error("There is no Dawn."); process.exit(0);';
  execFileSync(join(resources, "runtime", program("node")), ["--input-type=module", "-e", native], { cwd: join(resources, "worker"), env: environment(), stdio: ["ignore", "inherit", "inherit"] });
  say("the Node of the package loads the parts of the voices and of the effects that are made for this system");

  const { url, origin } = await startServer(server);
  const call = async (path, body) => {
    const answer = await fetch(url + path, { method: body ? "POST" : "GET", headers: { "x-alm": "1", "content-type": "application/json" }, ...(body && { body: JSON.stringify(body) }) });
    const text = await answer.text();
    assert(answer.ok, `${path}: ${answer.status} ${text.slice(0, 400)}`);
    return text && answer.headers.get("content-type")?.includes("json") ? JSON.parse(text) : text;
  };
  const health = await fetch(`${origin}/api/health`);
  assert.equal(health.status, 200);
  const tools = await call("/api/tools");
  assert(tools.platform && tools.entries.length > 0);
  say(`GET /api/health and GET /api/tools answer, for ${tools.platform}`);

  let running = await startApp(app);
  assert(running.worker.command.includes(join(resources, "runtime", program("node"))), running.worker.command);
  assert(running.worker.command.includes(join(resources, "worker", "main.js")), running.worker.command);
  say("the worker said hello, was told to start, and runs on the Node of the package");

  const ffmpeg = process.env.ALM_FFMPEG_DIR ?? (await installFfmpeg(call));
  const studio = await director(call, url);
  const clip = await studio.keep(demoClip(ffmpeg));

  // The worker has nothing but `ALM_SESSION_FILE` to find the server and be let in.
  const demo = await studio.render("Demo", [shot(clip, 48), card("Nobody looks up", 24, "title")]);
  const { result, error } = await studio.over(demo);
  assert(result?.assetId, error);
  const film = at("film.mp4");
  const { sha256 } = (await studio.find(result.assetId)).data;
  writeFileSync(film, Buffer.from(await (await fetch(`${url}/media/${sha256}`)).arrayBuffer()));
  assert.equal(framesOf(ffmpeg, film), 72);
  say("a film with a clip and a card came out with exactly 72 frames, of the 72 it should have");

  // While FFmpeg and the browser work, each time.
  const before = new Set(descendants(running.host.pid).map(({ pid }) => pid));
  const cancelled = await busy("Cancelled", MINUTES);
  await call(`/api/jobs/${cancelled}/cancel`, {});
  await until("the cancelled programs to be gone", () => descendants(running.host.pid).every(({ pid }) => before.has(pid)), 20_000);
  assert.equal((await studio.find(cancelled)).data.status, "cancelled");
  assert(descendants(running.host.pid).some(({ pid }) => pid === running.worker.pid), "The worker goes on.");
  say("cancelled command: its programs are gone, and the worker goes on");

  const last = await busy("Last", SECONDS);
  running.host.stdin.write("\n");
  assert.deepEqual(await running.ended, { code: 0, signal: null });
  assert.equal(read(at("ended")), "Told");
  assert.equal((await studio.find(last)).data.status, "succeeded", "It finished what it was doing.");
  await nobodyIsLeft("told to stop: the running film was finished");

  running = await startApp(app);
  await call(`/api/jobs/${await busy("Killed worker", MINUTES, () => endNow(running.worker.pid))}/cancel`, {});
  assert.deepEqual(await running.ended, { code: 0, signal: null });
  assert.equal(read(at("ended")), "GaveUp");
  await nobodyIsLeft("killed worker");

  running = await startApp(app);
  await call(`/api/jobs/${await busy("Killed app", MINUTES, () => endNow(running.host.pid))}/cancel`, {});
  await running.ended;
  await nobodyIsLeft("killed app");

  /**
   * Asks for a film whose clip is held for so many frames, waits until programs work on it, and then does `next`. The FFmpeg
   * that reads the clip needs nobody, so it would go on for long after the worker. The browser draws the cards.
   */
  async function busy(name, frames, next) {
    const cards = Array.from({ length: 8 }, (_, index) => card(`${name} ${index}`, 48, "presents"));
    const job = await studio.render(name, [shot(clip, frames), ...cards]);
    await until("FFmpeg and the browser to work", () => {
      const all = descendants(running.host.pid).map(({ command }) => command);
      return all.some((one) => one.includes("libx264") && !one.includes("pipe:0")) && all.some((one) => one.includes("--headless"));
    });
    assert.equal((await studio.find(job)).data.status, "running", "It is in the middle of it.");
    next?.();
    return job;
  }
}

/** Builds with Cargo what isn't built yet, and says where the program is. */
function built(folder, args, name) {
  const lines = execFileSync("cargo", [...args, "--locked", "--message-format=json"], { cwd: folder, stdio: ["ignore", "pipe", "inherit"], maxBuffer: 2 ** 28, encoding: "utf8" });
  const made = lines.split("\n").filter((line) => line.startsWith("{")).map((line) => JSON.parse(line)).findLast(({ target, executable }) => executable && target.name === name);
  assert(made, `Cargo made no ${name}.`);
  return made.executable;
}

/** Only the system's own folders, so that nobody's `claude` or `codex` is started, and nobody's home. */
function environment() {
  const kept = Object.entries(process.env).filter(([name]) => !/^(?:path|home|alm_.*)$/i.test(name));
  const { SystemRoot, LOCALAPPDATA, ALM_FFMPEG_DIR, ALM_BROWSER_PATH, PLAYWRIGHT_BROWSERS_PATH } = process.env;
  const caches = { win32: LOCALAPPDATA, darwin: join(homedir(), "Library/Caches") }[process.platform] ?? join(homedir(), ".cache");
  return {
    ...Object.fromEntries(kept),
    PATH: isWindows ? [join(SystemRoot, "System32"), SystemRoot].join(";") : "/usr/bin:/bin:/usr/sbin:/sbin",
    HOME: at("home"),
    // Playwright's own browser is the last resort, and it would look for that in the home.
    PLAYWRIGHT_BROWSERS_PATH: PLAYWRIGHT_BROWSERS_PATH ?? join(caches, "ms-playwright"),
    ...(ALM_FFMPEG_DIR && { ALM_FFMPEG_DIR }),
    ...(ALM_BROWSER_PATH && { ALM_BROWSER_PATH }),
  };
}

async function startServer(binary) {
  const env = { ...environment(), ALM_BIND: "127.0.0.1:0", ALM_DATA_DIR: at("data"), ALM_MEDIA_DIR: at("media"), ALM_TOOLS_DIR: at("tools") };
  const server = spawn(binary, [], { env, stdio: ["ignore", "pipe", "pipe"] });
  const ended = once(server, "close");
  cleanups.push(async () => {
    server.kill();
    await ended;
  });
  let said = "";
  for (const stream of [server.stdout, server.stderr]) stream.on("data", (chunk) => (said += chunk));
  const door = await until("the server", () => {
    assert.equal(server.exitCode, null, said);
    return /http:\/\/\S+\/enter\?\S+/.exec(said.replace(/\x1b\[[\d;]*m/g, ""))?.[0];
  });
  const proxy = await startSigningProxy(door, sessionFile);
  cleanups.push(proxy.stop);
  return { url: proxy.url, origin: new URL(door).origin };
}

/** Starts the app's side, and waits until its worker is ready for work. */
async function startApp(binary) {
  rmSync(at("worker.log"), { force: true });
  rmSync(at("ended"), { force: true });
  // The worker signs with this machine's name otherwise, and a log may be shown to anybody.
  const env = { ...environment(), ALM_WORKER_NAME: "smoke", ALM_SMOKE_RESOURCES: resources, ALM_SMOKE_FILMS: films };
  const host = spawn(binary, ["--ignored", "--exact", APP, "--nocapture"], { env, stdio: "pipe" });
  for (const stream of [host.stdout, host.stderr]) stream.on("data", (chunk) => (appSaid += chunk));
  host.stdin.on("error", () => {});
  const ended = once(host, "exit").then(([code, signal]) => ({ code, signal }));
  cleanups.push(async () => {
    host.kill("SIGKILL");
    await ended;
  });
  // It only gets this far after `start`.
  await until("the worker to be ready", () => {
    assert.equal(host.exitCode, null, "The app ended by itself.");
    return read(at("worker.log")).includes('"message":"ready"');
  });
  const worker = descendants(host.pid).find(({ parent }) => parent === host.pid);
  assert(worker, "The app has a worker.");
  return { host, worker, ended };
}

/** As *Accept Recommended Defaults* does it: the worker downloads what ALM's catalog names, and checks it. */
async function installFfmpeg(call) {
  await call("/api/tools/install", { ids: ["ffmpeg"] });
  const { version } = await until("FFmpeg to be installed", async () => {
    const ffmpeg = (await call("/api/tools")).entries.find(({ id }) => id === "ffmpeg");
    assert.notEqual(ffmpeg.status, "error", ffmpeg.error);
    return ffmpeg.installed && ffmpeg;
  }, 600_000);
  say(`the worker installed FFmpeg ${version}`);
  return at("tools", "ffmpeg", version);
}

/** What the director's page does with a film. */
async function director(call, url) {
  const projectId = randomUUID();
  const create = (kind, id, project, data) => call("/api/changes", { id: randomUUID(), label: "Smoke", ops: [{ op: "create", kind, id, projectId: project, data }] });
  await create("project", projectId, null, { type: "commercial", title: "Smoke", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false });
  // Without `since` it leaves out the jobs that are over.
  const find = async (id) => (await call("/api/sync?scope=studio&since=1")).entities.find((one) => one.id === id);
  return {
    find,
    async keep(path) {
      const facts = { sha256: await hashOf(path), bytes: statSync(path).size, name: "clip.mp4", mime: "video/mp4", rights: "cleared", projectId };
      const id = await new Studio(url).upload(path, facts);
      await until("the clip to be prepared", async () => Object.keys((await find(id))?.data.derived ?? {}).length > 0);
      return id;
    },
    async render(name, sections) {
      const [cutId, id] = [randomUUID(), randomUUID()];
      const mix = { tracks: [], scores: [], duckDb: -10, targetLufs: -16 };
      await create("cut", cutId, projectId, { name, number: 1, status: "draft", basis: {}, mix, format: { width: 640, height: 360, fps: 24 }, sections });
      await call("/api/jobs", { id, type: "render", projectId, input: { cutId, preset: "master" } });
      return id;
    },
    over: (id) => until("the film", async () => {
      const { data } = (await find(id)) ?? {};
      return ["succeeded", "failed", "cancelled"].includes(data?.status) && data;
    }, 300_000),
  };
}

/** The clip, and then its last frame for as long as it takes. */
function shot(assetId, frames) {
  return { id: randomUUID(), type: "clip", assetId, in: 0, frames, fit: "cover", muted: false };
}

function card(title, frames, template) {
  return { id: randomUUID(), type: "card", template, text: { title }, frames };
}

/** Two seconds with each frame's number on it, in the typeface that the worker brings along. */
function demoClip(ffmpeg) {
  const clip = at("clip.mp4");
  const label = "drawtext=fontfile=JetBrainsMono-Regular.ttf:text='%{n}':fontsize=96:fontcolor=white:x=24:y=24";
  const picture = ["-f", "lavfi", "-i", "testsrc2=size=640x360:rate=24", "-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000"];
  const args = ["-v", "error", ...picture, "-vf", label, "-t", "2", "-c:v", "libx264", "-pix_fmt", "yuv420p", "-c:a", "aac", clip];
  execFileSync(join(ffmpeg, program("ffmpeg")), args, { cwd: join(resources, "worker", "fonts"), stdio: ["ignore", "inherit", "inherit"] });
  assert.equal(framesOf(ffmpeg, clip), 48);
  return clip;
}

/** Decodes the whole file and counts. */
function framesOf(ffmpeg, file) {
  const args = ["-v", "error", "-select_streams", "v:0", "-count_frames", "-show_entries", "stream=nb_read_frames", "-of", "json", file];
  return Number(JSON.parse(execFileSync(join(ffmpeg, program("ffprobe")), args, { encoding: "utf8" })).streams[0].nb_read_frames);
}

/** Every program that runs on this computer. Windows also says when each one was `created`, in milliseconds. */
function processes() {
  if (isWindows) {
    const created = "@{n='Created';e={if($_.CreationDate){[int64]($_.CreationDate.ToUniversalTime()-[datetime]'1970-01-01').TotalMilliseconds}else{0}}}";
    const script = `Get-CimInstance Win32_Process | Select-Object ProcessId, ParentProcessId, Name, CommandLine, ${created} | ConvertTo-Json -Compress`;
    const raw = JSON.parse(execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", maxBuffer: 2 ** 26 }));
    const all = Array.isArray(raw) ? raw : raw ? [raw] : [];
    return all.map((one) => ({ pid: one.ProcessId, parent: one.ParentProcessId, command: one.CommandLine ?? one.Name ?? "", created: one.Created || undefined }));
  }
  const all = execFileSync("/bin/ps", ["-axww", ..."pid= ppid= stat= command=".split(" ").flatMap((column) => ["-o", column])], { encoding: "utf8", maxBuffer: 2 ** 26 });
  // One that has ended and that nobody has asked about yet runs no more.
  return [...all.matchAll(/^ *(\d+) +(\d+) +([^Z\s]\S*) +(.*)$/gm)].map(([, pid, parent, , command]) => ({ pid: Number(pid), parent: Number(parent), command }));
}

/** Whether Windows said when a program began. Without that, its number could be anybody's. */
function hasBegun(one) {
  return Number.isFinite(one?.created) && one.created > 0;
}

/**
 * Whoever `rootPid` started, and whoever those started. Windows gives the number of a program that has ended to a new one,
 * and its children keep the number of their parent: `csrss.exe` and `winlogon.exe` are there since the computer started, and
 * the one that started them has long ended. So with `requireTimestamps` somebody is only a child when both of them say when
 * they began, and it isn't the older one. A Mac and Linux give the children of a program that has ended to another one, and
 * say no times, so there the number is enough.
 */
export function collectDescendants(all, rootPid, { requireTimestamps }) {
  const top = all.find(({ pid }) => pid === rootPid);
  if (requireTimestamps && !hasBegun(top)) return [];
  const isChildOf = (one, parent) => one.parent === parent.pid && one.pid !== parent.pid && (!requireTimestamps || (hasBegun(one) && one.created >= parent.created));
  const found = [];
  for (let parents = [top ?? { pid: rootPid }]; parents.length > 0; ) {
    const children = all.filter((one) => one.pid !== rootPid && !found.includes(one) && parents.some((parent) => isChildOf(one, parent)));
    found.push(...children);
    parents = children;
  }
  return found;
}

/**
 * Whoever in `known` still runs, and anybody else who has something to do with the folder `home`, which nobody but this has.
 * With `requireTimestamps` one is only the same when it also began at the same time.
 */
export function findLeft(all, known, home, { requireTimestamps }) {
  return all.filter((one) => {
    const entry = known.get(one.pid);
    const isSame = entry?.command === one.command && (!requireTimestamps || (hasBegun(entry) && hasBegun(one) && entry.created === one.created));
    return isSame || one.command.includes(home);
  });
}

function descendants(pid) {
  const found = collectDescendants(processes(), pid, { requireTimestamps: isWindows });
  for (const { pid: one, command, created } of found) seen.set(one, { command, created });
  return found;
}

function left() {
  return findLeft(processes(), seen, home, { requireTimestamps: isWindows });
}

async function nobodyIsLeft(how) {
  const { size } = seen;
  assert(size > 2, "There was somebody to be left.");
  await until("every program to be gone", () => left().length === 0, 10_000).catch((error) => {
    throw new Error(`${how}. ${error.message}:\n${left().map(({ pid, command }) => `${pid} ${command.slice(0, 200)}`).join("\n")}`);
  });
  seen.clear();
  say(`${how}, and of ${size} programs none is left`);
}

function endNow(pid) {
  try {
    process.kill(pid, "SIGKILL");
  } catch {
    // It has gone.
  }
}

async function until(what, check, ms = 120_000) {
  for (const end = Date.now() + ms; ; await sleep(50)) {
    const found = await check();
    if (found) return found;
    if (Date.now() > end) throw new Error(`Waited ${ms / 1000} seconds for ${what}`);
  }
}

function read(path) {
  try {
    return readFileSync(path, "utf8");
  } catch {
    return "";
  }
}

function say(what) {
  console.log(`ok  ${what}`);
}
