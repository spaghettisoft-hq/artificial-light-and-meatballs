#!/usr/bin/env node
// Puts together what the desktop app carries besides itself, in `src-tauri/staged`: a Node of its own in `runtime`, and
// the worker with its packages in `worker`. `tauri.bundle.conf.json` packs both.
//
//   node apps/desktop/scripts/prepare-bundle.mjs [--target darwin-arm64|win-x64|linux-x64] [--use-local-node]
//
// `--use-local-node` copies the Node that runs this instead of downloading one, for tests. A release never uses it,
// because only the download is checked against the checksum of nodejs.org.
import { execFileSync, execSync } from "node:child_process";
import { createHash } from "node:crypto";
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

const NODE = "24.18.1";
/**
 * One line for each system, by the name that Node gives its downloads. `sha256` is from
 * https://nodejs.org/dist/v24.18.1/SHASUMS256.txt, and `os` and `cpu` are npm's names.
 */
const TARGETS = {
  "darwin-arm64": { os: "darwin", cpu: "arm64", archive: "tar.gz", sha256: "eb02f7fab96d3d67de40c5ec8566096fcb4c2026728787683ae5a97eb612b941" },
  "win-x64": { os: "win32", cpu: "x64", archive: "zip", sha256: "ec56b84a7551893ab2324ebdfdc4ab974a63b4781162600b68a1293cc3e53765" },
  "linux-x64": { os: "linux", cpu: "x64", archive: "tar.gz", sha256: "9f5eb6ac21845a66c493c91a253b1da32fd684e89e9b7202d4936982336be4ca" },
};

const repo = fileURLToPath(new URL("../../../", import.meta.url));
const staged = join(repo, "apps/desktop/src-tauri/staged");

const here = Object.keys(TARGETS).find((name) => TARGETS[name].os === process.platform && TARGETS[name].cpu === process.arch);
const { values: options } = parseArgs({ options: { target: { type: "string", default: here }, "use-local-node": { type: "boolean", default: false } } });
const target = TARGETS[options.target];
if (!target) throw new Error(`--target is one of ${Object.keys(TARGETS).join(", ")}.`);

rmSync(staged, { recursive: true, force: true, maxRetries: 3 });
buildWeb();
stageWorker(join(staged, "worker"));
await stageNode(join(staged, "runtime"));
console.log(`Staged ${options.target} in ${staged}`);

function buildWeb() {
  if (!existsSync(join(repo, "apps/web/dist/index.html"))) execSync("npm run build", { cwd: join(repo, "apps/web"), stdio: "inherit" });
}

/** The worker's bundle, with the packages it names installed next to it and nothing for any other system. */
function stageWorker(folder) {
  execFileSync(process.execPath, [join(repo, "apps/worker/scripts/bundle.mjs"), "--out", folder], { stdio: "inherit" });
  // The versions and checksums of everything come from the lockfile of the engines, which the tests ran with.
  const { dependencies, overrides } = JSON.parse(readFileSync(join(folder, "package.json"), "utf8"));
  const lock = JSON.parse(readFileSync(join(repo, "engines/package-lock.json"), "utf8"));
  lock.packages[""] = { dependencies, overrides };
  writeFileSync(join(folder, "package-lock.json"), JSON.stringify(lock));
  // No package here needs its install script. The one of ONNX Runtime would only get half a gigabyte for NVIDIA cards.
  execSync(`npm install --omit=dev --ignore-scripts --no-audit --no-fund --os=${target.os} --cpu=${target.cpu}`, {
    cwd: folder,
    stdio: "inherit",
    env: { ...process.env, ONNXRUNTIME_NODE_INSTALL_CUDA: "skip" },
  });
  rmSync(join(folder, "package-lock.json"));
  prune(join(folder, "node_modules"));
}

/** ONNX Runtime and Dawn bring their library for every system, and Whisper its source and builds for graphics cards that nobody asks for. */
function prune(packages) {
  const remove = (...path) => rmSync(join(packages, ...path), { recursive: true, force: true, maxRetries: 3 });
  const onnx = ["onnxruntime-node", "bin", "napi-v3"];
  for (const os of readdirSync(join(packages, ...onnx))) {
    if (os !== target.os) remove(...onnx, os);
    else for (const cpu of readdirSync(join(packages, ...onnx, os))) if (cpu !== target.cpu) remove(...onnx, os, cpu);
  }
  const whisper = `node-whisper-${target.os}-${target.cpu}`;
  for (const name of readdirSync(join(packages, "@fugood"))) if (name.startsWith("node-whisper-") && name !== whisper) remove("@fugood", name);
  for (const source of ["src", "whisper.cpp", "CMakeLists.txt"]) remove("@fugood", "whisper.node", source);
  // Windows has the compiler for shaders itself, and what is left is for whoever builds Dawn.
  const dawn = `${target.os}-${target.os === "darwin" ? "universal" : target.cpu}.dawn.node`;
  for (const name of readdirSync(join(packages, "webgpu", "dist"))) if (name !== dawn) remove("webgpu", "dist", name);
  remove("webgpu", "build");
  // Links to commands that nobody runs, which an installer can't carry everywhere.
  remove(".bin");
  for (const path of [[...onnx, target.os, target.cpu, "onnxruntime_binding.node"], ["@fugood", whisper, "index.node"], ["playwright-core", "package.json"], ["webgpu", "dist", dawn], ["webgpu", "LICENSE.md"]]) {
    if (!existsSync(join(packages, ...path))) throw new Error(`The worker's packages don't have ${path.join("/")}.`);
  }
}

async function stageNode(folder) {
  mkdirSync(folder, { recursive: true });
  const isWindows = target.os === "win32";
  const [program, license] = [join(folder, isWindows ? "node.exe" : "node"), join(folder, "LICENSE")];
  if (options["use-local-node"]) {
    if (process.version !== `v${NODE}` || options.target !== here) throw new Error(`--use-local-node needs Node ${NODE} for ${options.target}, and this is ${process.version} for ${here}.`);
    const local = realpathSync.native(process.execPath);
    copyFileSync(local, program);
    const beside = join(dirname(local), isWindows ? "LICENSE" : "../LICENSE");
    if (existsSync(beside)) copyFileSync(beside, license);
    else console.warn("This Node has no LICENSE beside it, so the bundle isn't fit to be given away.");
    return;
  }
  const name = `node-v${NODE}-${options.target}`;
  const response = await fetch(`https://nodejs.org/dist/v${NODE}/${name}.${target.archive}`);
  if (!response.ok) throw new Error(`nodejs.org answered ${response.status}.`);
  const bytes = Buffer.from(await response.arrayBuffer());
  const sha256 = createHash("sha256").update(bytes).digest("hex");
  if (sha256 !== target.sha256) throw new Error(`${name}.${target.archive} has the SHA-256 ${sha256}, and not the one it should have.`);
  const work = mkdtempSync(join(tmpdir(), "alm-node-"));
  try {
    const archive = join(work, `node.${target.archive}`);
    writeFileSync(archive, bytes);
    unpack(archive, work);
    copyFileSync(join(work, name, isWindows ? "node.exe" : "bin/node"), program);
    copyFileSync(join(work, name, "LICENSE"), license);
  } finally {
    rmSync(work, { recursive: true, force: true, maxRetries: 3 });
  }
}

/** The `tar` of Windows and of a Mac reads both kinds. The one that Git brings to Windows, and Linux's, can't read a zip. */
function unpack(archive, folder) {
  if (process.platform === "linux" && archive.endsWith(".zip")) return execFileSync("unzip", ["-q", archive, "-d", folder]);
  const tar = process.platform === "win32" ? join(process.env.SystemRoot, "System32", "tar.exe") : "tar";
  return execFileSync(tar, ["-xf", archive, "-C", folder]);
}
