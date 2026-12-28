// What used to need a Mac, on whatever this runs on and as if it ran elsewhere.
import assert from "node:assert/strict";
import { execFile } from "node:child_process";
import { copyFile, mkdir, readFile, symlink, writeFile } from "node:fs/promises";
import { basename, dirname, join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { promisify } from "node:util";
import { chromium } from "playwright-core";
import { filmFromCut, type Section } from "../../apps/web/src/film/index.ts";
import { makeSheets } from "../../apps/worker/src/panel/frames.ts";
import { numberedSheet } from "../../apps/worker/src/memes/see.ts";
import type { Files } from "../../apps/worker/src/files.ts";
import { installedBrowsers, launchBrowser, PLAYWRIGHTS_OWN } from "../browser.ts";
import { FileCache } from "../cache.ts";
import { concatList, renderFilm } from "../cut/render.ts";
import { Stage } from "../cut/stage.ts";
import { bringLabelFont } from "../media/label.ts";
import { convertHeic } from "../media/photo.ts";
import { probe } from "../media/probe.ts";
import { makeProxy } from "../media/proxy.ts";
import { convertCaf } from "../media/sound.ts";
import { makePoster, makeStrip } from "../media/stills.ts";
import type { Disk } from "../process.ts";
import { CantRead, ffmpeg } from "../tool.ts";
import { appleSound, TILED, TURNED, UPSIDE_DOWN } from "./apple.ts";
import { asset, bench, cutOf, SMALL } from "./bench.ts";
import { numberedClip, readNumbers, scratch } from "./helpers.ts";

const folder = await scratch();
const at = (name: string): string => join(folder, name);
const signal = new AbortController().signal;

/** The middle of a part of a picture, as it is seen. */
async function colorAt(path: string, crop: string): Promise<[number, number, number]> {
  const [r = 0, g = 0, b = 0] = await ffmpeg(["-i", path, "-vf", `format=gbrp,crop=${crop},scale=1:1:flags=area,format=rgb24`, "-frames:v", "1", "-f", "rawvideo", "-"]);
  return [r, g, b];
}

describe("an iPhone photo", () => {
  const TOP_LEFT = "40:40:20:20";
  const photos = [
    { name: "turned", bytes: TURNED, size: [200, 400], first: "red" },
    { name: "upside-down", bytes: UPSIDE_DOWN, size: [400, 200], first: "blue" },
    { name: "tiled", bytes: TILED, size: [1200, 600], first: "red" },
  ] as const;

  for (const platform of new Set([process.platform, "linux", "win32"] as const)) {
    it(`comes out whole and upright on ${platform}, or not at all`, async (test) => {
      for (const { name, bytes, size, first } of photos) {
        const target = at(`${name}-${platform}.png`);
        await writeFile(at(`${name}.heic`), bytes);
        const failed = await convertHeic(at(`${name}.heic`), target, { platform }).then(() => undefined, (error: unknown) => error);
        test.diagnostic(`${name}: ${failed ? "asks for another file" : "converted"}`);
        if (failed) {
          assert.notEqual(platform, "darwin", String(failed));
          assert(failed instanceof CantRead);
          assert.match(failed.message, /Save it as a JPEG or PNG/);
          continue;
        }
        const { picture } = await probe(target);
        assert.deepEqual([picture?.width, picture?.height], size, name);
        const [red, , blue] = await colorAt(target, TOP_LEFT);
        assert.equal(red > blue ? "red" : "blue", first, name);
      }
    });
  }

  it("is refused when only a part of it was read, though FFmpeg said nothing", async () => {
    // One that says it is ten times as large as what is in it.
    const lying = Buffer.from(TURNED);
    const size = lying.indexOf("ispe") + 8;
    lying.writeUInt32BE(4000, size);
    lying.writeUInt32BE(2000, size + 4);
    await writeFile(at("lying.heic"), lying);
    await assert.rejects(convertHeic(at("lying.heic"), at("lying.png"), { platform: "linux" }), CantRead);
  });
});

describe("an Apple sound", () => {
  it("is copied on every system, or says what to add instead", async () => {
    await ffmpeg(["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=1", at("ping.wav")]);
    await ffmpeg(["-i", at("ping.wav"), "-c:a", "pcm_s16be", at("plain.caf")]);
    await appleSound(at("ping.wav"), at("apple.caf"));
    await convertCaf(at("apple.caf"), at("apple.m4a"));
    assert.equal((await probe(at("apple.m4a"))).durationMs, 1000);
    for (const platform of ["linux", "win32"] as const) {
      await convertCaf(at("plain.caf"), at(`${platform}.m4a`), { platform });
      assert.equal((await probe(at(`${platform}.m4a`))).durationMs, 1000);
    }
    const unknown = await readFile(at("plain.caf"));
    unknown.write("zzzz", unknown.indexOf("lpcm"), "latin1");
    await writeFile(at("unknown.caf"), unknown);
    await assert.rejects(convertCaf(at("unknown.caf"), at("unknown.m4a"), { platform: "linux" }), (error) => error instanceof CantRead && /Save it as a WAV, M4A or MP3/.test(error.message));
  });
});

describe("colors", () => {
  const PATCHES = [[128, 128, 128], [192, 32, 32], [32, 160, 32], [32, 32, 192]] as const;
  const near = (one: readonly number[], other: readonly number[]): boolean => one.every((value, index) => Math.abs(value - (other[index] ?? 0)) <= 5);

  it("of a film stay what they are in the JPEGs made from it", async () => {
    const inputs = PATCHES.flatMap(([r, g, b]) => ["-f", "lavfi", "-i", `color=0x${Buffer.from([r, g, b]).toString("hex")}:s=160x360:r=24:d=1,format=gbrp`]);
    await ffmpeg([...inputs, "-filter_complex", "hstack=4,scale=out_color_matrix=bt709:out_range=tv,format=yuv420p", "-c:v", "libx264", "-crf", "4", "-colorspace", "bt709", "-color_range", "tv", at("patches.mp4")]);
    const clip = { frames: 24, fps: 24, width: 640, height: 360 };
    await makePoster(at("patches.mp4"), at("patches.jpg"));
    await makeStrip(at("patches.mp4"), at("patches-strip.jpg"), clip);
    const [sheet = ""] = await makeSheets({ video: at("patches.mp4"), frames: [3], fps: 24, folder, signal });
    for (const [path, width] of [[at("patches.jpg"), 160], [at("patches-strip.jpg"), 53], [sheet, 120]] as const) {
      for (const [index, wanted] of PATCHES.entries()) {
        const seen = await colorAt(path, `20:20:${Math.round((index + 0.5) * width) - 10}:40`);
        assert(near(seen, wanted), `${path}: ${seen} instead of ${wanted}`);
      }
    }
  });

  it("of a small clip get no darker on the way through a proxy and a render", async () => {
    await numberedClip(at("small.mp4"), { frames: 24, width: 640, height: 360 });
    const small = asset("small", { media: "video", mime: "video/mp4", frames: 24, fps: 24 });
    const { path } = await bench(folder, { small: at("small.mp4") })(cutOf([{ id: "a", type: "clip", assetId: "small", in: 0, frames: 24, fit: "cover", muted: true }]), [small]);
    const { picture } = await probe(at("small.mp4"));
    assert(picture);
    await makeProxy(at("small.mp4"), at("small-proxy.mp4"), picture, { silent: true });
    // As it is in the file. Asking for gray would convert it on the way.
    const brightness = async (file: string): Promise<number> => (await ffmpeg(["-i", file, "-frames:v", "1", "-f", "rawvideo", "-pix_fmt", "yuv420p", "-"]))[0] ?? 0;
    const original = await brightness(at("small.mp4"));
    assert.deepEqual([await brightness(path), await brightness(at("small-proxy.mp4"))], [original, original]);
  });
});

describe("paths that Windows or a person makes difficult", () => {
  it("are written so that FFmpeg reads them back", () => {
    const nasty = "C:\\Users\\Name O'Neil\\My Film's Cut\\shot 1.mp4";
    assert.equal(concatList([nasty, "D:\\b.mp4"], "win32"), "file 'C:/Users/Name O'\\''Neil/My Film'\\''s Cut/shot 1.mp4'\nfile 'D:/b.mp4'\n");
    // Elsewhere a backslash is a letter like any other.
    assert.equal(concatList(["/a\\b/it's.mp4"], "linux"), "file '/a\\b/it'\\''s.mp4'\n");
  });

  it("are refused when a line break would let them give FFmpeg orders", () => {
    for (const lineBreak of ["\n", "\r"]) assert.throws(() => concatList(["/fine.mp4", `/a${lineBreak}file /b.mp4`], "linux"), /line break/);
  });

  it("work for a whole render, and for labels", async () => {
    // Windows has no colon in a name, but one in front of every path.
    const home = at(`${process.platform === "win32" ? "" : "C: "}Ann O'Neil, My Film's [Cut]`);
    await mkdir(home);
    await numberedClip(join(home, "shot 1.mp4"), { frames: 48, width: 640, height: 360 });
    const shot = asset("shot", { media: "video", mime: "video/mp4", frames: 48, fps: 24 });
    const clip = (id: string, start: number): Section => ({ id, type: "clip", assetId: "shot", in: start, frames: 3, fit: "cover", muted: true });
    const { path } = await bench(home, { shot: join(home, "shot 1.mp4") })(cutOf([clip("a", 5), clip("b", 20)]), [shot]);
    assert.deepEqual(await readNumbers(path), [5, 6, 7, 20, 21, 22]);

    // White on black under the picture. Frame 0 of this clip is black, so nothing else on the sheet is bright.
    const [sheet = ""] = await makeSheets({ video: path, frames: [0, 1], fps: 24, folder: home, signal });
    await makePoster(path, join(home, "one.jpg"), { frame: 0 });
    const files = { download: async (name: string) => join(home, name) } as unknown as Files;
    const numbered = await numberedSheet({ files, folder: home, signal }, ["one.jpg", "one.jpg"]);
    const brightest = async (file: string, crop: string): Promise<number> => Math.max(...(await ffmpeg(["-i", file, "-vf", `crop=${crop},format=gray`, "-frames:v", "1", "-f", "rawvideo", "-"])));
    for (const file of [sheet, numbered]) {
      assert((await brightest(file, "480:24:0:274")) > 200, "There is a label.");
      assert((await brightest(file, "100:24:0:274")) < 40, "It is in the middle.");
    }
    assert.equal(await bringLabelFont(home), "mono.ttf");
  });
});

describe("browsers", () => {
  const only = (...paths: string[]): Disk => ({ canRun: (path) => paths.includes(path), read: () => "" });

  it("are looked for where each system keeps them, best first", () => {
    const windows = { platform: "win32", home: "C:\\Users\\name", env: { PROGRAMFILES: "C:\\Program Files", "ProgramFiles(x86)": "C:\\Program Files (x86)", LocalAppData: "C:\\Users\\name\\AppData\\Local" } } as const;
    const edge = "C:\\Program Files (x86)\\Microsoft\\Edge\\Application\\msedge.exe";
    const chrome = "C:\\Program Files\\Google\\Chrome\\Application\\chrome.exe";
    const own = "C:\\Users\\name\\AppData\\Local\\Google\\Chrome\\Application\\chrome.exe";
    assert.deepEqual(installedBrowsers(windows, only(own, chrome, edge)), [edge, chrome, own]);
    assert.deepEqual(installedBrowsers({ ...windows, env: {} }, only(edge)), []);

    const mac = { platform: "darwin", home: "/Users/alice", env: {} } as const;
    const [macChrome, macEdge] = ["/Users/alice/Applications/Google Chrome.app/Contents/MacOS/Google Chrome", "/Applications/Microsoft Edge.app/Contents/MacOS/Microsoft Edge"];
    assert.deepEqual(installedBrowsers(mac, only(macEdge, macChrome)), [macChrome, macEdge]);

    const linux = { platform: "linux", home: "/home/alice", env: { PATH: "/opt/bin:/usr/bin" } } as const;
    assert.deepEqual(installedBrowsers(linux, only("/usr/bin/brave-browser", "/opt/bin/chromium", "/usr/bin/google-chrome")), ["/usr/bin/google-chrome", "/opt/bin/chromium", "/usr/bin/brave-browser"]);
    assert.deepEqual(installedBrowsers({ ...linux, env: {} }, only("/snap/bin/chromium")), ["/snap/bin/chromium"]);
  });

  /** Where Playwright's own is. Playwright only says where the whole Chromium would be, so this asks the running one. */
  async function playwrightsShell(): Promise<string> {
    const browser = await chromium.launch({ args: ["--enable-automation"] });
    try {
      const devtools = await browser.newBrowserCDPSession();
      const [path = ""] = (await devtools.send("Browser.getBrowserCommandLine")).arguments;
      return path;
    } finally {
      await browser.close();
    }
  }

  it("are passed over when they don't start, unless one was asked for by name", async () => {
    const dud = at("google-chrome");
    await copyFile(process.execPath, dud);
    const machine = { platform: "linux", home: folder, env: { PATH: folder } } as const;
    const { browser, path } = await launchBrowser(machine, only(dud));
    await browser.close();
    assert.equal(path, PLAYWRIGHTS_OWN);
    await assert.rejects(launchBrowser({ ...machine, env: { ALM_BROWSER_PATH: dud } }));
    const shell = await playwrightsShell();
    const asked = await launchBrowser({ ...machine, env: { ALM_BROWSER_PATH: shell } });
    await asked.browser.close();
    assert.equal(asked.path, shell);
  });

  it("include Playwright's own when only its headless shell was installed", async () => {
    const installed = dirname(dirname(await playwrightsShell()));
    assert.match(basename(installed), /^chromium_headless_shell-/);
    const shellOnly = at("shell-only");
    await mkdir(shellOnly);
    await symlink(installed, join(shellOnly, basename(installed)), "junction");
    // Playwright reads the variable once, when it is loaded, so this takes a process of its own.
    const script = `
      import { existsSync } from "node:fs";
      import { chromium } from "playwright-core";
      import { launchBrowser } from "./browser.ts";
      const nothing = { canRun: () => false, read: () => "" };
      const { browser, path } = await launchBrowser({ env: {}, platform: process.platform, home: "" }, nothing);
      const page = await browser.newPage();
      await page.setContent("<title>drawn</title>");
      console.log(JSON.stringify({ path, title: await page.title(), whole: existsSync(chromium.executablePath()) }));
      await browser.close();`;
    const { stdout } = await promisify(execFile)(process.execPath, ["--input-type=module", "--eval", script], {
      cwd: fileURLToPath(new URL("..", import.meta.url)),
      env: { ...process.env, PLAYWRIGHT_BROWSERS_PATH: shellOnly },
    });
    assert.deepEqual(JSON.parse(stdout), { path: PLAYWRIGHTS_OWN, title: "drawn", whole: false });
  });

  it("that were updated in place draw everything again", async () => {
    /** The browser that is here, under another version. */
    const versioned = (version: string): Stage =>
      new Stage(async () => {
        const opened = await launchBrowser();
        opened.browser.version = () => version;
        return opened;
      });
    await numberedClip(at("plain.mp4"), { frames: 12, width: 640, height: 360 });
    const plain = asset("plain", { media: "video", mime: "video/mp4", frames: 12, fps: 24 });
    const cut = cutOf([{ id: "card", type: "card", template: "title", text: { title: "Now" }, frames: 6 }, { id: "clip", type: "clip", assetId: "plain", in: 0, frames: 6, fit: "cover", muted: true }]);
    const sections = new FileCache(at("versions"));
    const drawnBy = async (version: string): Promise<string[]> => {
      await using stage = versioned(version);
      const request = { film: filmFromCut(cut, [cut, plain]), look: SMALL, targetLufs: -16 };
      const made = await renderFilm(request, at("version.mp4"), { stage, sections, workFolder: folder, fetch: async () => ({ path: at("plain.mp4"), mime: "video/mp4" }) });
      return made.sections.filter(({ reused }) => !reused).map(({ id }) => id);
    };
    assert.deepEqual(await drawnBy("140.0.1"), ["card", "clip"]);
    assert.deepEqual(await drawnBy("140.0.1"), []);
    assert.deepEqual(await drawnBy("140.0.2"), ["card"], "No browser had a part in the clip.");
  });

  it("stops a stage right away when its signal aborts", async () => {
    let opened = 0;
    const preAborted = new AbortController();
    preAborted.abort(new Error("already stopped"));
    await using idle = new Stage(async () => (opened++, launchBrowser()), preAborted.signal);
    await assert.rejects(idle.use({ width: 320, height: 180 }, async () => undefined), /already stopped/);
    assert.equal(opened, 0, "An aborted stage never starts a browser.");

    const stop = new AbortController();
    let captured = 0;
    let abortedAt = 0;
    let openedBrowser: Awaited<ReturnType<typeof launchBrowser>>["browser"] | undefined;
    {
      await using stage = new Stage(async () => {
        const result = await launchBrowser();
        openedBrowser = result.browser;
        return result;
      }, stop.signal);
      await assert.rejects(
        stage.use({ width: 320, height: 180 }, async (easel) => {
          await easel.show({ overlays: [], fps: 24 });
          assert((await easel.snap(0, "png", false)).length > 0, "Captured at least one frame before abort.");
          captured += 1;
          setTimeout(() => {
            abortedAt = performance.now();
            stop.abort(new Error("stopped"));
          }, 50);
          for (let frame = 1; frame < 500; frame++) {
            await easel.snap(frame, "png", false);
            captured += 1;
          }
        }),
      );
      const settledMs = performance.now() - abortedAt;
      assert(captured >= 1 && captured < 500, `Expected abort mid-capture, got ${captured} captures.`);
      assert(abortedAt > 0 && stop.signal.aborted, "Stage aborted after signal fired.");
      assert(settledMs < 10_000, `Aborted stage settled promptly (${Math.round(settledMs)} ms after abort).`);
      assert(openedBrowser !== undefined, "Browser was launched.");
      if (openedBrowser.isConnected()) {
        await new Promise<void>((resolve, reject) => {
          const timer = setTimeout(() => reject(new Error("Browser stayed connected after abort.")), 5_000);
          openedBrowser!.once("disconnected", () => {
            clearTimeout(timer);
            resolve();
          });
        });
      }
      assert.equal(openedBrowser.isConnected(), false, "Browser disconnected on abort before stage disposal.");
    }
  });
});
