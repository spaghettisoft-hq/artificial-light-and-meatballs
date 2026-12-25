#!/usr/bin/env node
// Runs all of ALM on this machine with a throwaway database and media folder.
//
//   node scripts/dev-stack.mjs [--json] [--web dev|built|none] [--worker <file>] [--no-seed] [--onboarding]
//
// With --json it prints one line when everything is up:
//   { "url", "api", "direct", "sessionFile", "dataDir", "mediaDir", "pids": { "api", "web"?, "worker"? } }
// `url` and `api` sign in for whoever calls them, see signing-proxy.mjs. `direct` is the server itself. It
// takes only a secret of its own, and the one for agents is in `sessionFile`.
// An empty studio opens on /welcome the first time. Here that counts as skipped, unless --onboarding asks for it.
// SIGTERM or Ctrl-C stops what this script started, and nothing else. Every port and folder is
// its own, so any number of stacks can run at once.
import { execFileSync, spawn } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";
import { startSigningProxy } from "./signing-proxy.mjs";

const repo = dirname(dirname(fileURLToPath(import.meta.url)));
const { values: options } = parseArgs({
  options: {
    json: { type: "boolean", default: false },
    web: { type: "string", default: "dev" },
    worker: { type: "string" },
    "no-seed": { type: "boolean", default: false },
    onboarding: { type: "boolean", default: false },
  },
});
if (!["dev", "built", "none"].includes(options.web)) throw new Error("--web is dev, built or none");

const cleanups = [];
let stopping;

/** Undoes everything in reverse order, once. */
function stop(code) {
  stopping ??= (async () => {
    for (const cleanup of cleanups.reverse()) await cleanup();
    process.exit(code);
  })();
  return stopping;
}

/** Starts a child in its own process group, and stops the stack if the child dies by itself. */
function start(name, command, args, env = {}) {
  const child = spawn(command, args, {
    cwd: repo,
    env: { ...process.env, ...env },
    stdio: ["ignore", "pipe", "pipe"],
    detached: true,
  });
  const gone = new Promise((resolve) => child.once("exit", resolve));
  cleanups.push(async () => {
    if (child.pid === undefined) return;
    try {
      process.kill(-child.pid, "SIGTERM");
    } catch {
      return; // It has already gone.
    }
    const timer = setTimeout(() => process.kill(-child.pid, "SIGKILL"), 5000);
    await gone;
    clearTimeout(timer);
  });
  child.once("error", (error) => {
    console.error(`${name}: ${error.message}`);
    stop(1);
  });
  child.once("exit", () => {
    if (stopping) return;
    console.error(`${name} stopped by itself.`);
    stop(1);
  });
  const lines = [child.stdout, child.stderr].map((input) => createInterface({ input }));
  for (const reader of lines) reader.on("line", (line) => console.error(`${name}: ${line.replace(/ticket=\w+/, "ticket=…")}`));
  /** Waits for something a child prints once it is up. */
  const says = (what) =>
    new Promise((resolve) => {
      for (const reader of lines) {
        reader.on("line", (line) => {
          // Vite colors its address.
          const found = what.exec(line.replace(/\x1b\[[\d;]*m/g, ""));
          if (found) resolve(found[0]);
        });
      }
    });
  return { pid: child.pid, says };
}

for (const signal of ["SIGINT", "SIGTERM"]) process.on(signal, () => stop(0));

try {
  execFileSync("cargo", ["build", "--locked", "--quiet", "--package", "alm-api"], {
    cwd: repo,
    stdio: ["ignore", 2, 2],
  });
  const target = process.env.CARGO_TARGET_DIR ?? join(repo, "target");
  const binary = join(target, "debug", "alm-api");

  const [dataDir, mediaDir] = ["alm-data-", "alm-media-"].map((name) => {
    const folder = mkdtempSync(join(tmpdir(), name));
    cleanups.push(() => rmSync(folder, { recursive: true, force: true }));
    return folder;
  });

  const api = start("api", binary, [], {
    ALM_BIND: "127.0.0.1:0",
    ALM_DATA_DIR: dataDir,
    ALM_MEDIA_DIR: mediaDir,
    ALM_WEB_DIR: options.web === "built" ? join(repo, "apps/web/dist") : "",
  });
  const door = await api.says(/http:\/\/\S+\/enter\?\S+/);
  const sessionFile = join(dataDir, "session.json");
  const proxy = await startSigningProxy(door, sessionFile);
  cleanups.push(proxy.stop);
  const stack = {
    url: proxy.url,
    api: proxy.url,
    direct: new URL(door).origin,
    sessionFile,
    dataDir,
    mediaDir,
    pids: { api: api.pid },
  };

  if (!options.onboarding) {
    const onboarding = { version: 1, status: "skipped", at: "picture", projectId: randomUUID(), passed: [] };
    const headers = { "Content-Type": "application/json", "X-ALM": "1" };
    const answer = await fetch(`${proxy.url}/api/settings`, { method: "PATCH", headers, body: JSON.stringify({ onboarding }) });
    if (!answer.ok) throw new Error(`The first run can't be skipped: ${answer.status}`);
  }
  if (!options["no-seed"]) {
    for (const name of ["last-fork", "nine-oclock"]) {
      const file = join(repo, "seed/demo", `${name}.storyboard.json`);
      execFileSync(binary, ["import-storyboard", file, "--session", sessionFile], { stdio: ["ignore", 2, 2] });
    }
  }
  if (options.worker) {
    // A script runs on this same Node, and anything else runs as it is.
    const isScript = /\.[cm]?[jt]s$/.test(options.worker);
    const [command, args] = isScript ? [process.execPath, [options.worker]] : [options.worker, []];
    const worker = start("worker", command, args, { ALM_SESSION_FILE: sessionFile });
    stack.pids.worker = worker.pid;
  }
  if (options.web === "dev") {
    // Vite moves on to the next port when this one is taken. Without the lock it also starts beside another stack's.
    const vite = join(repo, "apps/web/node_modules/vite/bin/vite.js");
    const args = [vite, join(repo, "apps/web"), "--host", "127.0.0.1", "--bypass-lock"];
    const web = start("web", process.execPath, args, { ALM_API: stack.api });
    stack.pids.web = web.pid;
    stack.url = await web.says(/http:\/\/(?:127\.0\.0\.1|localhost):\d+/);
  }
  console.log(options.json ? JSON.stringify(stack) : `\nALM is at ${stack.url}\n`);
} catch (error) {
  console.error(error.message);
  await stop(1);
}
