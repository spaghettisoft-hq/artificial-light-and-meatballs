import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { type Browser, type BrowserServer, chromium, type Page } from "playwright-core";
import { type Machine, readEnv } from "./paths.ts";
import { type Disk, findOnPath, killTree, passedOn, realDisk, tellWatcher } from "./process.ts";

/** Without these a busy machine draws the same frame a little differently from one run to the next. */
const SAME_EVERY_TIME = [
  "--disable-checker-imaging",
  "--disable-threaded-animation",
  "--disable-partial-raster",
  // One way of drawing colour and letters.
  "--disable-gpu",
  "--force-color-profile=srgb",
  "--font-render-hinting=none",
  "--disable-lcd-text",
  "--disable-dev-shm-usage",
];

/** Edge comes with Windows, and Chrome is what most others have. */
const ON_WINDOWS = ["Microsoft/Edge/Application/msedge.exe", "Google/Chrome/Application/chrome.exe"];
const ON_A_MAC = ["Google Chrome.app/Contents/MacOS/Google Chrome", "Microsoft Edge.app/Contents/MacOS/Microsoft Edge"];
const ON_LINUX = ["google-chrome-stable", "google-chrome", "chromium", "chromium-browser", "brave-browser", "microsoft-edge-stable"];
/** Where Linux keeps them, for a worker that was started with a short `PATH`. */
const LINUX_FOLDERS = ["/usr/bin", "/usr/local/bin", "/snap/bin"];

/** The browsers on this machine that can draw for ALM, best first. */
export function installedBrowsers({ env, platform, home }: Machine, disk: Disk = realDisk): string[] {
  const places = (): string[] => {
    if (platform === "win32") {
      const roots = ["ProgramFiles", "ProgramFiles(x86)", "LOCALAPPDATA"].flatMap((name) => readEnv(env, name, platform) ?? []);
      return ON_WINDOWS.flatMap((path) => roots.map((root) => win32.join(root, path)));
    }
    if (platform === "darwin") return ON_A_MAC.flatMap((path) => ["/Applications", posix.join(home, "Applications")].map((folder) => posix.join(folder, path)));
    return ON_LINUX.flatMap((name) => [findOnPath(name, { env, platform, disk }) ?? [], LINUX_FOLDERS.map((folder) => posix.join(folder, name))].flat());
  };
  return [...new Set(places())].filter(disk.canRun);
}

/** What stands for a path when Playwright picked the program. */
export const PLAYWRIGHTS_OWN = "playwright-bundled";

export type OpenBrowser = { browser: Browser; path: string };

/**
 * Headless Chromium, set up to draw the same thing the same way every time. `ALM_BROWSER_PATH` names one, and then no
 * other is tried. Otherwise it is the first one here that starts, and Playwright's own when none does: a company may
 * forbid Edge to run without a window, and one from a Linux store may not leave its box.
 */
export async function launchBrowser(machine: Machine = { env: process.env, platform: process.platform, home: homedir() }, disk?: Disk): Promise<OpenBrowser> {
  const open = async (path: string, timeout = 180_000): Promise<OpenBrowser> => ({ browser: await chromium.launch({ executablePath: path, args: SAME_EVERY_TIME, timeout }), path });
  const chosen = readEnv(machine.env, "ALM_BROWSER_PATH", machine.platform);
  if (chosen) return open(chosen);
  for (const path of installedBrowsers(machine, disk)) {
    const opened = await open(path, 30_000).catch(() => undefined);
    if (opened) return opened;
  }
  // Without a path: `chromium.executablePath()` names the whole Chromium, and `install --only-shell` brings only the shell.
  return { browser: await chromium.launch({ args: SAME_EVERY_TIME, timeout: 180_000 }), path: PLAYWRIGHTS_OWN };
}

export async function openBrowser(): Promise<Browser> {
  return (await launchBrowser()).browser;
}

/** Where a page that draws in 3D lives. Nobody has this address, and it is answered here. It has to be `https`, because only a safe page may encode video. */
export const PREVIS_ORIGIN = "https://previs.alm";
/** Nothing listens here. Whatever got past everything else ends at it. */
const NOBODY = "http://127.0.0.1:9";

/** The graphics card, through the way each system draws, and no way out. */
const IN_3D = [
  "--use-gl=angle",
  "--enable-webgl",
  "--ignore-gpu-blocklist",
  "--force-color-profile=srgb",
  `--proxy-server=${NOBODY}`,
  "--proxy-bypass-list=<-loopback>",
  "--force-webrtc-ip-handling-policy=disable_non_proxied_udp",
];
const HARDWARE: Partial<Record<NodeJS.Platform, string>> = { darwin: "--use-angle=metal", linux: "--use-angle=vulkan", win32: "--use-angle=d3d11" };
const SOFTWARE = ["--use-angle=swiftshader", "--enable-unsafe-swiftshader"];
/** What a page of ours may do. Code that came along with a shot gets no more than that. */
const ALONE = "default-src 'none'; script-src 'self'; img-src 'self' blob: data:; connect-src 'self'; style-src 'unsafe-inline'; worker-src 'none'; child-src 'none'; base-uri 'none'; form-action 'none'";

/** How ANGLE and Mesa call it when the processor draws. */
const IS_SOFTWARE = /swiftshader|llvmpipe|softpipe|software|basic render/i;

type Served = { body: Buffer | string; type: string };
type PrevisLimits = {
  /** After this long everything it started is killed, whatever it is doing. */
  limitMs: number;
  signal?: AbortSignal | undefined;
  /** `software` leaves the graphics card alone. Otherwise it is tried first. */
  gl?: "software" | undefined;
  machine?: Machine;
  disk?: Disk;
};

/** It ran out of time. `message` is a plain sentence. */
export class TookTooLong extends Error {
  override name = "TookTooLong";
}

/** None that is here has WebGL2. `message` is a plain sentence. */
export class NoBrowserIn3d extends Error {
  override name = "NoBrowserIn3d";
}

/** A browser for one previs, which ends with it. */
export type PrevisBrowser = AsyncDisposable & {
  path: string;
  /** What draws, in the words of its driver. */
  renderer: string;
  usedSoftwareGl: boolean;
  /** A page with nothing of anybody in it: no cookies, no sign-in, no storage and no network. It gets only what `serve` has for a path. */
  open: (serve: (path: string) => Served | undefined) => Promise<Page>;
  /** Kills it with everything it started, and resolves once that is gone. Everything that waits for it fails then. */
  kill: (why?: unknown) => Promise<void>;
  /** Why it was killed, if it was. */
  readonly killedFor: unknown;
};

/** Remembered once a headless machine without a GPU already fell back to SwiftShader, so later shots skip wasted hardware probes. */
let defaultSoftwareOnly = false;

/**
 * Chromium for a shot in rough 3D, which may bring code that a model wrote. It always stays in its sandbox, and there
 * is no way to start it without. The graphics card draws, and where WebGL2 doesn't start on it, such as on a server without
 * one, the processor does. `usedSoftwareGl` says so. Titles, captions and slides never come here: see `SAME_EVERY_TIME`.
 */
export async function launchPrevisBrowser({ limitMs, signal, gl, machine, disk }: PrevisLimits): Promise<PrevisBrowser> {
  signal?.throwIfAborted();
  const isDefaultMachine = machine === undefined && disk === undefined;
  const target = machine ?? { env: process.env, platform: process.platform, home: homedir() };
  const chosen = readEnv(target.env, "ALM_BROWSER_PATH", target.platform);
  const skipHardware = gl === "software" || (isDefaultMachine && !chosen && defaultSoftwareOnly);
  const until = performance.now() + limitMs;
  const hardware = HARDWARE[target.platform];
  const ways = [...(skipHardware ? [] : [[...IN_3D, ...(hardware ? [hardware] : [])]]), [...IN_3D, ...SOFTWARE]];
  const paths = chosen ? [chosen] : [...installedBrowsers(target, disk), undefined];
  let trouble: unknown;
  // Every browser gets to try the card before any of them does without it.
  for (const args of ways) {
    for (const path of paths) {
      signal?.throwIfAborted();
      if (performance.now() >= until) throw new TookTooLong("The browser took too long to start.");
      try {
        const opened = await startIn3d({ path, args, until, signal });
        if (opened) {
          if (isDefaultMachine && !chosen && !skipHardware && opened.usedSoftwareGl) defaultSoftwareOnly = true;
          return opened;
        }
      } catch (error) {
        signal?.throwIfAborted();
        // There is one limit for all of them together.
        if (error instanceof TookTooLong) throw error;
        trouble ??= error;
      }
    }
  }
  throw new NoBrowserIn3d("No browser on this computer can draw in 3D. Install or update Chrome, and try again.", { cause: trouble });
}

/** Nothing when it starts and has no WebGL2. */
async function startIn3d({ path, args, until, signal }: { path: string | undefined; args: string[]; until: number; signal: AbortSignal | undefined }): Promise<PrevisBrowser | undefined> {
  /** What is left of the one limit, however long each step before took. */
  const left = (): number => Math.max(1, until - performance.now());
  const server = await chromium.launchServer({
    ...(path && { executablePath: path }),
    args, chromiumSandbox: true, host: "127.0.0.1", env: passedOn(), timeout: Math.min(30_000, left()), handleSIGHUP: false, handleSIGINT: false, handleSIGTERM: false,
  });
  const lifeline = holdOn(server, left(), signal);
  try {
    const browser = await chromium.connect(server.wsEndpoint(), { timeout: Math.min(30_000, left()) });
    const made: PrevisBrowser = {
      path: path ?? PLAYWRIGHTS_OWN, renderer: "", usedSoftwareGl: false,
      open: (serve) => openAlone(browser, serve),
      kill: lifeline.kill,
      get killedFor() {
        return lifeline.killedFor;
      },
      [Symbol.asyncDispose]: async () => {
        await lifeline.kill();
        await browser.close().catch(() => undefined);
      },
    };
    const page = await made.open(() => ({ body: "<!doctype html>", type: "text/html" }));
    const renderer = await page.evaluate(() => {
      const pen = document.createElement("canvas").getContext("webgl2");
      const more = pen?.getExtension("WEBGL_debug_renderer_info");
      return pen && String(pen.getParameter(more ? more.UNMASKED_RENDERER_WEBGL : pen.RENDERER));
    });
    await page.context().close();
    if (renderer) return Object.assign(made, { renderer, usedSoftwareGl: IS_SOFTWARE.test(renderer) });
  } catch (error) {
    await lifeline.kill();
    throw lifeline.killedFor ?? error;
  }
  await lifeline.kill();
  return undefined;
}

/** Sees to it that a browser is gone at its limit, when somebody calls it off and when its work is done. */
function holdOn(server: BrowserServer, left: number, signal: AbortSignal | undefined): { kill: (why?: unknown) => Promise<void>; readonly killedFor: unknown } {
  const child = server.process();
  tellWatcher(child, true);
  let killing: Promise<void> | undefined;
  let killedFor: unknown;
  const kill = (why?: unknown): Promise<void> => {
    if (!killing) {
      killedFor = why;
      clearTimeout(limit);
      signal?.removeEventListener("abort", stop);
      killing = killTree(child, { graceMs: 0 });
    }
    return killing;
  };
  const stop = (): void => void kill(signal?.reason);
  const limit = setTimeout(() => void kill(new TookTooLong("It took too long, so ALM stopped it.")), left);
  signal?.addEventListener("abort", stop, { once: true });
  if (signal?.aborted) stop();
  return {
    kill,
    get killedFor() {
      return killedFor;
    },
  };
}

async function openAlone(browser: Browser, serve: (path: string) => Served | undefined): Promise<Page> {
  const context = await browser.newContext({ serviceWorkers: "block", acceptDownloads: false, permissions: [], deviceScaleFactor: 1, storageState: { cookies: [], origins: [] } });
  // A browser that is killed while it asks for something has nobody left to answer.
  const answer = (sent: Promise<void>): Promise<void> => sent.catch(() => undefined);
  // Another window that the page opened gets nothing at all.
  await context.route("**/*", (route) => answer(route.abort()));
  await context.routeWebSocket(/.*/, (socket) => socket.close());
  await context.addInitScript(() => {
    for (const name of ["RTCPeerConnection", "webkitRTCPeerConnection", "WebTransport"]) Reflect.deleteProperty(window, name);
  });
  const page = await context.newPage();
  await page.route("**/*", async (route) => {
    const { origin, pathname } = new URL(route.request().url());
    const file = origin === PREVIS_ORIGIN ? serve(pathname) : undefined;
    await answer(file ? route.fulfill({ body: file.body, headers: { "content-type": file.type, "content-security-policy": ALONE } }) : route.abort());
  });
  await page.goto(`${PREVIS_ORIGIN}/`);
  return page;
}
