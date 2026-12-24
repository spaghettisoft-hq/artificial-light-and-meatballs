// A copy of the Mac app for tests: its own name and data, a studio and a feed on this machine, a
// throwaway signing key, and the socket that lets a test press keys. See src-tauri/src/drive.rs.
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, writeFileSync } from "node:fs";
import { createServer, request } from "node:http";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export const desktop = fileURLToPath(new URL("..", import.meta.url));
export const IDENTIFIER = "com.spaghettisoft.alm.test";
export const NAME = "ALM Test";
export const STUDIO = "http://127.0.0.1:47310";
export const FEED = "http://127.0.0.1:47311";
const library = join(homedir(), "Library");
const configIn = (home) => join(home, "Library/Application Support", IDENTIFIER);
const config = configIn(homedir());
const LSREGISTER =
  "/System/Library/Frameworks/CoreServices.framework/Frameworks/LaunchServices.framework/Support/lsregister";

export const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

/** Builds `version` once into `folder`, and returns the app, the update archive and its signature. */
export function build(folder, version) {
  const out = join(folder, version);
  const made = { app: join(out, `${NAME}.app`), archive: join(out, "update.app.tar.gz"), signature: join(out, "update.app.tar.gz.sig") };
  if (existsSync(made.signature)) return made;
  mkdirSync(out, { recursive: true });
  const key = join(folder, "throwaway.key");
  const tauri = join(desktop, "node_modules/.bin/tauri");
  if (!existsSync(key)) execFileSync(tauri, ["signer", "generate", "--ci", "--password", "", "--write-keys", key], { stdio: "ignore" });
  const settings = {
    version,
    productName: NAME,
    identifier: IDENTIFIER,
    bundle: { macOS: { infoPlist: "test.plist" } },
    plugins: {
      updater: {
        pubkey: readFileSync(`${key}.pub`, "utf8").trim(),
        endpoints: [`${FEED}/alm/latest.json`],
        dangerousInsecureTransportProtocol: true,
      },
    },
  };
  // App Transport Security lets a page on this machine load without a certificate only when told.
  const plist = join(desktop, "src-tauri/test.plist");
  writeFileSync(plist, '<?xml version="1.0"?><plist version="1.0"><dict><key>NSAppTransportSecurity</key><dict><key>NSAllowsLocalNetworking</key><true/></dict></dict></plist>');
  try {
    execFileSync(tauri, ["build", "--features", "drive", "--bundles", "app", "--config", JSON.stringify(settings)], {
      cwd: desktop,
      stdio: ["ignore", 2, 2],
      env: {
        CARGO_BUILD_JOBS: "4",
        ...process.env,
        ALM_DESKTOP_ORIGIN: STUDIO,
      },
    });
  } finally {
    rmSync(plist);
  }
  renameSync(join(desktop, "src-tauri/target/release/bundle/macos", `${NAME}.app`), made.app);
  // The folder in the archive has the release's name, and the installed app another, as after a rename.
  execFileSync("/usr/bin/tar", ["-C", out, "-czf", made.archive, "-s", `/^${NAME}\\.app/Artificial Light and Meatballs.app/`, `${NAME}.app`], { env: { COPYFILE_DISABLE: "1" } });
  execFileSync(tauri, ["signer", "sign", "--app-version", version, "--private-key-path", key, "--password", "", made.archive], { stdio: "ignore" });
  return made;
}

/** The process IDs of the test app, wherever it runs from. */
export function running() {
  try {
    return execFileSync("/usr/bin/pgrep", ["-f", `${NAME}\\.app/Contents/MacOS/alm`], { encoding: "utf8" }).trim().split("\n").map(Number);
  } catch {
    return [];
  }
}

export async function until(what, check, ms = 15_000) {
  const end = Date.now() + ms;
  for (;;) {
    const found = await check();
    if (found) return found;
    if (Date.now() > end) throw new Error(`Waited ${ms} ms for ${what}`);
    await sleep(15);
  }
}

export const gone = () => until("the app to quit", () => running().length === 0);

/**
 * Opens the app as Finder would, with a link when there is one. `home` moves its Downloads, which
 * macOS guards with a question that nobody may be there to answer.
 */
export function launch(app, links = [], home) {
  // For a moment after a quit, macOS answers that the app is still closing.
  return until("macOS to open the app", () => {
    try {
      execFileSync("/usr/bin/open", [...(home ? ["--env", `HOME=${home}`] : []), "-a", app, ...links], { stdio: "ignore" });
      return true;
    } catch {
      return false;
    }
  });
}

/** Sends requests to the running app. A string is a script for the page, an object is a request. */
export async function drive(home = homedir()) {
  const socket = await until("the app to answer", () => new Promise((done) => {
    const trying = createConnection(join(configIn(home), "drive.sock"));
    trying.once("connect", () => done(trying)).once("error", () => done(null));
  }), 40_000);
  socket.on("error", () => {});
  const waiting = [];
  createInterface({ input: socket }).on("line", (line) => waiting.shift()?.(JSON.parse(line)));
  const ask = (request) =>
    new Promise((done, fail) => {
      if (socket.destroyed) throw new Error("The app has gone");
      waiting.push(done);
      socket.once("close", () => fail(new Error("The app closed")));
      socket.write(`${JSON.stringify(request)}\n`);
    });
  socket.setMaxListeners(0);
  // Between two pages there is nobody to answer.
  const js = async (script) => {
    const answer = await ask({ js: script });
    return answer?.error === "no answer" ? null : answer;
  };
  return {
    ask,
    js,
    menu: (id) => ask({ menu: id }),
    state: () => ask("state"),
    close: () => socket.destroy(),
    /** Waits for the page to say something true. */
    see: (script, ms) => until(script, () => js(script), ms).catch(async (error) => {
      throw new Error(`${error.message}\nThe page is at ${await js("location.href")}`);
    }),
  };
}

/** Forgets everything the test app kept, and takes its link scheme back out of macOS. */
export function forget(...apps) {
  for (const app of apps) {
    try {
      execFileSync(LSREGISTER, ["-u", app], { stdio: "ignore" });
    } catch {
      // It was never registered.
    }
  }
  for (const path of [
    config,
    join(library, "WebKit", IDENTIFIER),
    join(library, "Caches", IDENTIFIER),
    join(library, "HTTPStorages", IDENTIFIER),
    join(library, "HTTPStorages", `${IDENTIFIER}.binarycookies`),
    join(library, "Preferences", `${IDENTIFIER}.plist`),
    join(library, "Saved Application State", `${IDENTIFIER}.savedState`),
  ]) {
    rmSync(path, { recursive: true, force: true });
  }
}

/** Runs a script that prints one line of JSON once it is ready, such as dev-stack. */
export function startStack(args) {
  const child = spawn(process.execPath, args, { stdio: ["ignore", "pipe", "ignore"] });
  const ready = new Promise((done, fail) => {
    createInterface({ input: child.stdout }).once("line", (line) => done(JSON.parse(line)));
    child.once("exit", () => fail(new Error("The studio did not start")));
  });
  return { ready, stop: () => new Promise((done) => child.once("exit", done).kill("SIGTERM")) };
}

/** The address the test app is pinned to. It passes everything to the stack, until it is told to go away. */
export function startStudio(target) {
  const rules = { refuse: () => false, hold: () => null };
  const server = createServer((from, to) => {
    if (rules.refuse(from)) return to.writeHead(503).end();
    const onward = request(new URL(from.url, target), { method: from.method, headers: from.headers }, (answer) => {
      to.writeHead(answer.statusCode, answer.headers);
      to.flushHeaders();
      // A held answer has begun, and its contents wait.
      Promise.resolve(rules.hold(from)).then(() => answer.pipe(to));
    });
    onward.on("error", () => to.destroy());
    to.on("close", () => onward.destroy());
    from.pipe(onward);
  });
  const { port, hostname } = new URL(STUDIO);
  return {
    rules,
    up: () => new Promise((done) => server.listen(Number(port), hostname, done)),
    down: () => new Promise((done) => (server.close(done), server.closeAllConnections())),
  };
}

/** An update feed. `files` can change while it runs. */
export function startFeed() {
  const files = new Map();
  const server = createServer(({ url }, to) => {
    const body = files.get(url);
    to.writeHead(body ? 200 : 404).end(body);
  });
  const { port, hostname } = new URL(FEED);
  return {
    files,
    up: () => new Promise((done) => server.listen(Number(port), hostname, done)),
    down: () => new Promise((done) => (server.close(done), server.closeAllConnections())),
  };
}
