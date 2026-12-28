import { createHash } from "node:crypto";
import { readdir, readFile } from "node:fs/promises";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Browser, CDPSession, Page } from "playwright-core";
import { launchBrowser, type OpenBrowser } from "../browser.ts";
import { onlyInBundle } from "../shipped.ts";
import type { Drawing, StageApi, Words } from "./page/api.ts";

declare const window: { stage: StageApi };

const ORIGIN = "http://stage.alm";
const TYPES: Readonly<Record<string, string>> = { html: "text/html", js: "text/javascript", css: "text/css", woff2: "font/woff2", svg: "image/svg+xml" };
export type Size = { width: number; height: number };
/** Long side of a printed page. */
const PRINT_INCHES = 13.333;
/** CDP screenshot and print calls have no Playwright timeout of their own, so bound them here. */
const CAPTURE_MS = 60_000;
/** How long `browser.close()` gets during teardown before we stop waiting on a stuck browser. */
const CLOSE_MS = 5_000;
/** A file that never moves. A PDF keeps its letters as letters. */
export type StillFile = "png" | "jpg" | "pdf";
type Picture = { path: string; mime: string };
/** One of a brand's typefaces, under the name its cards ask for. */
export type FaceFile = { family: string; file: Picture };
type Asset = { body: Buffer; type: string };
type Bundle = { files: Map<string, Asset>; hash: string };

let bundle: Promise<Bundle> | undefined;

/** Gets the page once for each process. */
function pageBundle(): Promise<Bundle> {
  bundle ??= loadPage();
  return bundle;
}

/** `ALM_STAGE_DIR`: the page as somebody built it before. Without it, that is the one in the worker's bundle, and from source it is built now. */
async function loadPage(): Promise<Bundle> {
  const built = process.env.ALM_STAGE_DIR || onlyInBundle("stage/");
  const page = built ? await readFolder(built) : await (await import("./build-stage.ts")).buildStage();
  const files = new Map<string, Asset>();
  const hash = createHash("sha256");
  // In one order, so the same page has the same hash wherever it comes from.
  for (const [name, contents] of [...page].sort(([a], [b]) => (a < b ? -1 : 1))) {
    files.set(name === "index.html" ? "/" : `/${name}`, { body: Buffer.from(contents), type: TYPES[name.split(".").at(-1) ?? ""] ?? "application/octet-stream" });
    hash.update(name).update(contents);
  }
  return { files, hash: hash.digest("hex") };
}

async function readFolder(folder: string | URL): Promise<Map<string, Uint8Array>> {
  const path = typeof folder === "string" ? folder : fileURLToPath(folder);
  return new Map(await Promise.all((await readdir(path)).map(async (name) => [name, await readFile(join(path, name))] as const)));
}

/** A headless browser that draws exact frames. It starts when first needed. */
export class Stage implements AsyncDisposable {
  private opened: Promise<OpenBrowser> | undefined;
  private readonly idle: Easel[] = [];
  private readonly open: () => Promise<OpenBrowser>;
  private readonly signal: AbortSignal | undefined;
  private readonly onAbort: () => void;
  private disposed = false;

  constructor(open: () => Promise<OpenBrowser> = launchBrowser, signal?: AbortSignal) {
    this.open = open;
    this.signal = signal;
    this.onAbort = () => void this.closeBrowser();
    signal?.addEventListener("abort", this.onAbort, { once: true });
  }

  /**
   * Changes whenever a card, a font or the browser does, so old sections are drawn again. It asks the browser that is
   * running, because Chrome and Edge update themselves in place, and one film must not show both versions.
   */
  async version(): Promise<string> {
    this.signal?.throwIfAborted();
    const [{ hash }, { browser, path }] = await Promise.all([pageBundle(), this.launch()]);
    this.signal?.throwIfAborted();
    return createHash("sha256").update(JSON.stringify([hash, path, browser.version()])).digest("hex");
  }

  /** Lends out a page of the right size. */
  async use<T>(size: Size, work: (easel: Easel) => Promise<T>): Promise<T> {
    this.signal?.throwIfAborted();
    const at = this.idle.findIndex((one) => one.size.width === size.width && one.size.height === size.height);
    const easel = at >= 0 ? this.idle.splice(at, 1)[0] : undefined;
    const mine = easel ?? (await Easel.open((await this.launch()).browser, size, this.signal));
    try {
      const result = await work(mine);
      if (this.disposed || this.signal?.aborted) await withLimit(mine.close(), CLOSE_MS, "Closing a page").catch(() => undefined);
      else this.idle.push(mine);
      return result;
    } catch (error) {
      await withLimit(mine.close(), CLOSE_MS, "Closing a page").catch(() => undefined);
      throw error;
    }
  }

  async [Symbol.asyncDispose](): Promise<void> {
    this.disposed = true;
    this.signal?.removeEventListener("abort", this.onAbort);
    await this.closeBrowser();
  }

  private async closeBrowser(): Promise<void> {
    const opened = await this.opened?.catch(() => undefined);
    if (!opened) return;
    await withLimit(opened.browser.close().catch(() => undefined), CLOSE_MS, "Closing the browser").catch(() => undefined);
  }

  private launch(): Promise<OpenBrowser> {
    this.signal?.throwIfAborted();
    if (!this.opened) {
      this.opened = this.open().then(async (opened) => {
        if (this.disposed || this.signal?.aborted) {
          await withLimit(opened.browser.close().catch(() => undefined), CLOSE_MS, "Closing the browser").catch(() => undefined);
          this.signal?.throwIfAborted();
          throw new Error("The stage was closed while the browser was starting.");
        }
        return opened;
      });
      void this.opened.catch(() => undefined);
    }
    return this.opened;
  }
}

/** One page showing one picture at a time. */
export class Easel {
  /** Files on disk the page may load, by the name it asks for. */
  private readonly images = new Map<string, Asset>();
  readonly size: Size;
  private readonly page: Page;
  private readonly devtools: CDPSession;
  private readonly signal: AbortSignal | undefined;

  private constructor(size: Size, page: Page, devtools: CDPSession, signal: AbortSignal | undefined) {
    this.size = size;
    this.page = page;
    this.devtools = devtools;
    this.signal = signal;
  }

  static async open(browser: Browser, size: Size, signal?: AbortSignal): Promise<Easel> {
    signal?.throwIfAborted();
    const { files } = await pageBundle();
    const page = await browser.newPage({ viewport: size, deviceScaleFactor: 1 });
    try {
      const easel = new Easel(size, page, await page.context().newCDPSession(page), signal);
      await page.route("**/*", async (route) => {
        const { origin, pathname } = new URL(route.request().url());
        const file = origin === ORIGIN ? (files.get(pathname) ?? easel.images.get(pathname)) : undefined;
        // Nothing on this page may reach the network.
        await (file ? route.fulfill({ body: file.body, contentType: file.type }) : route.abort()).catch(() => undefined);
      });
      await page.goto(`${ORIGIN}/`);
      await page.evaluate(() => window.stage.start());
      await easel.devtools.send("Emulation.setDefaultBackgroundColorOverride", { color: { r: 0, g: 0, b: 0, a: 0 } });
      return easel;
    } catch (error) {
      await page.close().catch(() => undefined);
      throw error;
    }
  }

  /** Puts up a section. `image` is the file behind its picture, `logo` the mark on its card and `font` the file of its typeface. */
  async show(drawing: Drawing, image?: Picture, logo?: Picture, font?: Picture, faces: readonly FaceFile[] = []): Promise<void> {
    this.images.clear();
    const url = image && (await this.serve(image));
    const logoUrl = logo && (await this.serve(logo));
    const fontUrl = font && (await this.serve(font));
    const fonts = await Promise.all(faces.map(async ({ family, file }) => ({ family, url: await this.serve(file) })));
    await this.page.evaluate((one) => window.stage.show(one), { ...drawing, ...(url && { url }), ...(logoUrl && { logoUrl }), ...(fontUrl && { fontUrl }), ...(fonts.length > 0 && { fonts }) });
  }

  private async serve({ path, mime }: Picture): Promise<string> {
    const url = `/image/${createHash("sha256").update(path).digest("hex")}`;
    this.images.set(url, { body: await readFile(path), type: mime });
    return url;
  }

  /**
   * The PNG of each frame, up to the last one that looks different from the one before. Whoever
   * reads them holds that one to the end.
   */
  async *frames(count: number): AsyncGenerator<Buffer> {
    const looks = await this.page.evaluate((frames) => window.stage.looks(frames), count);
    const last = looks.findLastIndex((look, frame) => look !== looks[frame - 1]);
    let picture: Buffer | undefined;
    for (let frame = 0; frame <= last; frame++) {
      this.signal?.throwIfAborted();
      if (!picture || looks[frame] !== looks[frame - 1]) {
        await this.page.evaluate((at) => window.stage.draw(at), frame);
        picture = await this.capture();
      }
      yield picture;
    }
  }

  /** What is up, on one of its frames, as a file. `bare` leaves its words out. */
  async snap(frame: number, type: "png" | "jpeg", bare: boolean): Promise<Buffer> {
    await this.page.evaluate((at) => window.stage.draw(at), frame);
    await this.page.evaluate((on) => window.stage.bare(on), bare);
    return this.capture(type);
  }

  /** The words of what is up, on one of its frames. */
  async words(frame: number): Promise<Words[]> {
    return this.page.evaluate((at) => (window.stage.draw(at), window.stage.words()), frame);
  }

  /** The lines on a design that nobody can read where they are. */
  async unread(): Promise<string[]> {
    return this.page.evaluate(() => window.stage.unread());
  }

  /** Prints one page for each drawing. Its words stay words. */
  async print(pages: readonly { drawing: Drawing; frame: number; image?: Picture | undefined; logo?: Picture | undefined }[], faces: readonly FaceFile[] = []): Promise<Buffer> {
    this.images.clear();
    const fonts = await Promise.all(faces.map(async ({ family, file }) => ({ family, url: await this.serve(file) })));
    const drawings = await Promise.all(
      pages.map(async ({ drawing, frame, image, logo }) => {
        const url = image && (await this.serve(image));
        const logoUrl = logo && (await this.serve(logo));
        return { ...drawing, frame, fonts, ...(url && { url }), ...(logoUrl && { logoUrl }) };
      }),
    );
    const { width, height } = this.size;
    // As large as a slide in PowerPoint, whatever the drawing's own size.
    const inches = (side: number): string => `${((side * PRINT_INCHES) / Math.max(width, height)).toFixed(4)}in`;
    const paper = { width: inches(width), height: inches(height) };
    await this.page.evaluate(([all, size]) => window.stage.pages(all, size), [drawings, paper] as const);
    const file = await withLimit(this.page.pdf({ ...paper, printBackground: true }), CAPTURE_MS, "Printing slides", this.signal);
    await this.page.evaluate((size) => window.stage.pages([], size), paper);
    return file;
  }

  /** One frame as a finished file. The page of a PDF has the picture's own shape. */
  async still(frame: number, file: StillFile): Promise<Buffer> {
    if (file !== "pdf") return this.snap(frame, file === "jpg" ? "jpeg" : "png", false);
    await this.page.evaluate((at) => window.stage.draw(at), frame);
    const { width, height } = this.size;
    return withLimit(this.page.pdf({ width: `${width}px`, height: `${height}px`, printBackground: true, pageRanges: "1" }), CAPTURE_MS, "Printing a still", this.signal);
  }

  async close(): Promise<void> {
    await this.page.close().catch(() => undefined);
  }

  private async capture(format: "png" | "jpeg" = "png"): Promise<Buffer> {
    const quality = format === "jpeg" ? { quality: 92 } : { optimizeForSpeed: true };
    const { data } = await withLimit(this.devtools.send("Page.captureScreenshot", { format, ...quality }), CAPTURE_MS, "Capturing a frame", this.signal);
    return Buffer.from(data, "base64");
  }
}

/** Bounds a browser call that has no Playwright timeout of its own, and stops waiting when `signal` aborts. */
function withLimit<T>(work: Promise<T>, ms: number, what: string, signal?: AbortSignal): Promise<T> {
  if (signal?.aborted) {
    work.catch(() => undefined);
    return Promise.reject(signal.reason);
  }
  return new Promise<T>((resolve, reject) => {
    const finish = (settle: () => void): void => {
      clearTimeout(timer);
      signal?.removeEventListener("abort", onAbort);
      settle();
    };
    const onAbort = (): void => finish(() => reject(signal?.reason));
    const timer = setTimeout(() => finish(() => reject(new Error(`${what} took longer than ${Math.round(ms / 1000)} seconds.`))), ms);
    signal?.addEventListener("abort", onAbort, { once: true });
    work.then(
      (value) => finish(() => resolve(value)),
      (error: unknown) => finish(() => reject(error)),
    );
  });
}
