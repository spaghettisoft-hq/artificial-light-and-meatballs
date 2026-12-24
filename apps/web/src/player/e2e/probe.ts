import { type Page, visit } from "./browser";
import type { Film } from "../../film";
import type { FilmPlayer } from "../player";
import type { Bench } from "../lab/bench";

declare global {
  interface Window {
    bench: Bench;
    player: FilmPlayer;
    host: HTMLElement;
    readBarcode: (data: Uint8ClampedArray, width: number, height: number) => string;
    /** The clip and frame on top of a deck, as "clip:frame". */
    readFront: (root: Element) => string;
    readPicture: (url: string) => Promise<string>;
    /** The clip and frame a film wants at a frame. */
    wanted: (film: Film, frame: number) => { clip: number; frame: number; into: number };
  }
}

export type Fixture = "cuts" | "imported" | "demo" | "hundred" | "beeps";

/** Opens an empty page with the engine and the barcode reader. */
export async function openBench(page: Page): Promise<void> {
  await visit(page, "/player-lab.html?bare", () => window.bench !== undefined);
  await page.evaluate(installReader);
}

/** A player showing one fixture, full window, with sound unlocked. */
export async function openPlayer(page: Page, fixture: Fixture): Promise<void> {
  await openBench(page);
  await showFixture(page, fixture);
}

/** Puts a fixture on a page that `openBench` has opened. */
export async function showFixture(page: Page, fixture: Fixture): Promise<void> {
  await page.evaluate(async (name) => {
    const { FilmPlayer, buildFilm, cutFilm, labUrl, loadManifest, projects } = window.bench;
    const manifest = await loadManifest();
    const film =
      name === "cuts"
        ? cutFilm(projects.cutsProject(manifest))
        : name === "imported"
          ? cutFilm(projects.importedProject(manifest))
          : name === "beeps"
            ? cutFilm(projects.oneClip(manifest, "beeps"))
            : buildFilm(
              name === "demo" ? projects.demoProject(manifest) : projects.hundredScenes(manifest),
              { mix: projects.scores() },
            );
    const host = document.createElement("div");
    host.style.cssText = "position:fixed;inset:0;background:#000";
    document.body.append(host);
    window.host = host;
    window.player = new FilmPlayer({ resolve: labUrl });
    window.player.setFilm(film);
    window.player.attach(host);
  }, fixture);
  await page.mouse.click(4, 4);
  await page.waitForTimeout(900);
  await page.waitForFunction(() => window.player.stats.loading === 0);
}

function installReader(): void {
  const width = 320;
  const height = 180;
  const canvas = document.createElement("canvas");
  canvas.width = width;
  canvas.height = height;
  const context = canvas.getContext("2d", { willReadFrequently: true });
  window.readBarcode = (data, wide, high) => {
    const cell = (40 * wide) / 1280;
    const x0 = (wide - 20 * cell) / 2;
    const y = Math.round(high - cell);
    const bits = Array.from({ length: 20 }, (_, index) => {
      const at = (y * wide + Math.round(x0 + (index + 0.5) * cell)) * 4;
      return (data[at] ?? 0) + (data[at + 1] ?? 0) + (data[at + 2] ?? 0) > 384 ? 1 : 0;
    });
    const number = (from: number, to: number): number =>
      bits.slice(from, to).reduce((sum: number, bit) => sum * 2 + bit, 0);
    const parity = bits.slice(6, 18).reduce((sum: number, bit) => sum + bit, 0) % 2;
    const good = bits[0] === 1 && bits[1] === 0 && bits[19] === 1 && parity === bits[18];
    return good ? `${number(2, 6)}:${number(6, 18)}` : "unreadable";
  };
  const read = (source: CanvasImageSource): string => {
    if (!context) return "none";
    context.clearRect(0, 0, width, height);
    context.drawImage(source, 0, 0, width, height);
    return window.readBarcode(context.getImageData(0, 0, width, height).data, width, height);
  };
  window.readFront = (root) => {
    const front = root.querySelector("[data-front]");
    return front instanceof HTMLVideoElement ? read(front) : front ? "not video" : "nothing";
  };
  window.readPicture = async (url) => {
    const image = new Image();
    image.src = url;
    await image.decode();
    return read(image);
  };
  window.wanted = (film, frame) => {
    const segment = film.segments.find((one) => frame >= one.at && frame < one.at + one.frames);
    if (segment?.picture.type !== "video") return { clip: -1, frame: -1, into: -1 };
    const { assetId, in: start } = segment.picture;
    const clip = assetId === "long" ? 15 : Number(assetId.split("-")[1]);
    return { clip, frame: start + frame - segment.at, into: frame - segment.at };
  };
}

export function report(engine: string, name: string, numbers: object): void {
  console.log(`MEASURED ${engine} ${name} ${JSON.stringify(numbers)}`);
}

export function percentile(values: readonly number[], share: number): number {
  const sorted = [...values].sort((a, b) => a - b);
  const value = sorted[Math.min(sorted.length - 1, Math.floor(sorted.length * share))] ?? 0;
  return Math.round(value * 100) / 100;
}
