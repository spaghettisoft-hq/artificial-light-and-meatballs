import { homedir } from "node:os";
import { posix, win32 } from "node:path";
import { type Browser, chromium } from "playwright-core";
import { type Machine, readEnv } from "./paths.ts";
import { type Disk, findOnPath, realDisk } from "./process.ts";

/** Without these a busy Mac draws the same frame a little differently from one run to the next. */
const SAME_EVERY_TIME = [
  // Finish every stage of a frame before showing it, however long that takes.
  "--run-all-compositor-stages-before-draw",
  "--disable-new-content-rendering-timeout",
  "--disable-checker-imaging",
  "--disable-threaded-animation",
  "--disable-partial-raster",
  // One way of drawing colour and letters.
  "--disable-gpu",
  "--force-color-profile=srgb",
  "--font-render-hinting=none",
  "--disable-lcd-text",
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
