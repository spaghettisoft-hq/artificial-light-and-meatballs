import { readFile } from "node:fs/promises";
import { openBrowser } from "../browser.ts";
import { ToolError } from "../tool.ts";

/** Long side of the picture made from a drawing. A drawing is sharp at any size, so small ones are drawn large. */
const DRAWN_SIZE = 1920;

type Size = { width: number; height: number };

/**
 * Draws an SVG to a see-through PNG and returns the size it says it has, or the size it was drawn at.
 * It is shown as an image, where a browser runs no scripts and fetches nothing, and the page is cut
 * off from the network as well.
 */
export async function drawSvg(source: string, target: string, signal?: AbortSignal): Promise<Size> {
  const svg = await readFile(source);
  const { isSized, box } = readTag(svg.toString("utf8"));
  signal?.throwIfAborted();
  const browser = await openBrowser();
  const stop = (): void => void browser.close().catch(() => undefined);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    signal?.throwIfAborted();
    const context = await browser.newContext({ deviceScaleFactor: 1, offline: true });
    await context.route("**/*", (route) => route.abort());
    const page = await context.newPage();
    const url = `data:image/svg+xml;base64,${svg.toString("base64")}`;
    await page.setContent(`<style>*{margin:0}img{position:absolute;transform-origin:0 0}</style><img src="${url}">`);
    const image = page.locator("img");
    // The browser knows every unit, and what to do when a drawing says little about its size.
    const own = await image.evaluate((one: HTMLImageElement) =>
      one.decode().then(() => {
        const { width, height } = one.getBoundingClientRect();
        return { width, height };
      }, () => undefined),
    );
    const size = isSized ? own : (box ?? own);
    if (!own || !size || size.width <= 0 || size.height <= 0) throw new ToolError("The browser can't draw that SVG.");
    const scale = DRAWN_SIZE / Math.max(size.width, size.height);
    const drawn = { width: atLeastOne(size.width * scale), height: atLeastOne(size.height * scale) };
    // A viewBox fits itself to any size. Without one, a larger canvas would hold the same small picture
    // in its corner, so the drawing keeps its own size and is enlarged as a whole.
    const laidOut = box ? { ...drawn, by: 1 } : { ...size, by: scale };
    await image.evaluate((one: HTMLImageElement, { width, height, by }) => {
      Object.assign(one.style, { width: `${width}px`, height: `${height}px`, transform: `scale(${by})` });
    }, laidOut);
    await page.setViewportSize(drawn);
    signal?.throwIfAborted();
    await page.screenshot({ path: target, omitBackground: true });
    return isSized ? { width: atLeastOne(size.width), height: atLeastOne(size.height) } : drawn;
  } finally {
    signal?.removeEventListener("abort", stop);
    await browser.close().catch(() => undefined);
  }
}

/** Whether a drawing names a size of its own, which a share of the page is not, and the shape of its viewBox. */
function readTag(svg: string): { isSized: boolean; box: Size | undefined } {
  const tag = /<svg\b[^>]*>/i.exec(svg.replace(/<!--[\s\S]*?-->/g, ""))?.[0] ?? "";
  const [, , width = 0, height = 0] = /\sviewBox\s*=\s*["']([^"']+)["']/i.exec(tag)?.[1]?.trim().split(/[\s,]+/).map(Number) ?? [];
  return {
    isSized: /\s(?:width|height)\s*=\s*["']\s*[\d.]+\s*[a-z]*\s*["']/i.test(tag),
    box: width > 0 && height > 0 && Number.isFinite(width / height) ? { width, height } : undefined,
  };
}

const atLeastOne = (value: number): number => Math.max(1, Math.round(value));
