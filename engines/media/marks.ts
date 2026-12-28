import { readFile } from "node:fs/promises";
import { openBrowser } from "../browser.ts";
import { ToolError } from "../tool.ts";

/**
 * Lays a drawing over a picture and saves both as one PNG, as large as the picture. `svg` is the inside of an
 * SVG that is `units` wide. The page is cut off from the network, and gets both as data.
 */
export async function drawOver(picture: { path: string; mime: string }, svg: (ratio: number) => string, target: string, { units, signal }: { units: number; signal?: AbortSignal }): Promise<void> {
  const data = (await readFile(picture.path)).toString("base64");
  signal?.throwIfAborted();
  const browser = await openBrowser();
  const stop = (): void => void browser.close().catch(() => undefined);
  signal?.addEventListener("abort", stop, { once: true });
  try {
    signal?.throwIfAborted();
    const context = await browser.newContext({ deviceScaleFactor: 1, offline: true });
    const page = await context.newPage();
    await page.setContent(`<style>*{margin:0}img,svg{position:absolute;inset:0}</style><img src="data:${picture.mime};base64,${data}">`);
    const size = await page.locator("img").evaluate((one: HTMLImageElement) => one.decode().then(() => ({ width: one.naturalWidth, height: one.naturalHeight }), () => undefined));
    if (!size?.width || !size.height) throw new ToolError("The browser can't open that picture.");
    const { width, height } = size;
    await page.setViewportSize(size);
    await page.locator("body").evaluate((body, drawing) => body.insertAdjacentHTML("beforeend", drawing), `<svg width="${width}" height="${height}" viewBox="0 0 ${units} ${(units * height) / width}">${svg(width / height)}</svg>`);
    signal?.throwIfAborted();
    await page.screenshot({ path: target });
  } finally {
    signal?.removeEventListener("abort", stop);
    await browser.close().catch(() => undefined);
  }
}
