// A copy of the Mac app for tests: its own name and films, a feed on this machine, a throwaway signing
// key, and the socket that lets a test press keys. See src-tauri/src/drive.rs.
import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import { createConnection } from "node:net";
import { homedir } from "node:os";
import { join } from "node:path";
import { createInterface } from "node:readline";
import { fileURLToPath } from "node:url";

export const desktop = fileURLToPath(new URL("..", import.meta.url));
export const IDENTIFIER = "com.spaghettisoft.alm.test";
export const NAME = "ALM Test";
export const FEED = "http://127.0.0.1:47311";
const library = join(homedir(), "Library");
const configIn = (home) => join(home, "Library/Application Support", IDENTIFIER);
const config = configIn(homedir());
/** Where a test build keeps its films. See src-tauri/src/home.rs. */
export const filmsIn = (home = homedir()) => join(configIn(home), "alm");
/** All that the test app keeps anywhere. */
export const KEPT = [
  config,
  join(library, "WebKit", IDENTIFIER),
  join(library, "Caches", IDENTIFIER),
  join(library, "HTTPStorages", IDENTIFIER),
  join(library, "HTTPStorages", `${IDENTIFIER}.binarycookies`),
  join(library, "Preferences", `${IDENTIFIER}.plist`),
  join(library, "Saved Application State", `${IDENTIFIER}.savedState`),
];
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
      },
    });
  } finally {
    rmSync(plist);
  }
  const target = process.env.CARGO_TARGET_DIR ?? join(desktop, "src-tauri/target");
  execFileSync("/usr/bin/ditto", [join(target, "release/bundle/macos", `${NAME}.app`), made.app]);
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
 * macOS guards with a question that nobody may be there to answer. `log` gets all that it prints.
 */
export function launch(app, links = [], { home, log } = {}) {
  const more = [...(home ? ["--env", `HOME=${home}`] : []), ...(log ? ["--stdout", log, "--stderr", log] : [])];
  // For a moment after a quit, macOS answers that the app is still closing.
  return until("macOS to open the app", () => {
    try {
      execFileSync("/usr/bin/open", [...more, "-a", app, ...links], { stdio: "ignore" });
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
  for (const path of KEPT) {
    rmSync(path, { recursive: true, force: true });
  }
}

/** What the running app wrote down for agents: where it is, and their secret. */
export function session(home) {
  return JSON.parse(readFileSync(join(filmsIn(home), "data/session.json"), "utf8"));
}

/** Whether anything answers at a port of this machine. */
export function answers(port) {
  return new Promise((done) => {
    const trying = createConnection(Number(port), "127.0.0.1");
    trying.once("connect", () => (trying.destroy(), done(true))).once("error", () => done(false));
  });
}

/** Another program that has a port. */
export async function squat(port) {
  const server = createServer((_from, to) => to.end("Not ALM"));
  await new Promise((done, fail) => server.once("error", fail).listen(Number(port), "127.0.0.1", done));
  return () => new Promise((done) => (server.close(done), server.closeAllConnections()));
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
