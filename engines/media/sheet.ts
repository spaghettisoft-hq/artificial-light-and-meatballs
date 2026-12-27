import { readFile } from "node:fs/promises";
import { openBrowser } from "../browser.ts";
import { ToolError } from "../tool.ts";

export type Panel = { path: string; mime: string; /** What stands above it. */ number: number };

const WIDTH = 1024;
const HEIGHT = 768;

/**
 * Puts several pictures on one page, two side by side, each whole and with its number above it. The page is cut off from
 * the network, and gets the pictures as data.
 */
export async function putOnSheet(panels: readonly Panel[], target: string, { signal }: { signal?: AbortSignal } = {}): Promise<void> {
  const figures = await Promise.all(panels.map(async ({ path, mime, number }) => `<figure><figcaption>${number}</figcaption><img src="data:${mime};base64,${(await readFile(path)).toString("base64")}"></figure>`));
  signal?.throwIfAborted();
  const browser = await openBrowser();
  try {
    const context = await browser.newContext({ deviceScaleFactor: 1, offline: true, viewport: { width: 2 * WIDTH, height: HEIGHT } });
    const page = await context.newPage();
    await page.setContent(`<style>
      *{margin:0;box-sizing:border-box} body{display:grid;grid-template-columns:repeat(2,${WIDTH}px);background:#fff}
      figure{display:grid;grid-template-rows:64px ${HEIGHT}px;padding:0 8px 8px} figcaption{font:700 48px/64px Helvetica,Arial,sans-serif;color:#000}
      img{width:100%;height:100%;object-fit:contain;object-position:left top}
    </style>${figures.join("")}`);
    const isWhole = await page.locator("body").evaluate((body) => Promise.all([...body.querySelectorAll("img")].map((one) => one.decode())).then(() => true, () => false));
    if (!isWhole) throw new ToolError("The browser can't open one of those pictures.");
    signal?.throwIfAborted();
    await page.screenshot({ path: target, fullPage: true });
  } finally {
    await browser.close();
  }
}
