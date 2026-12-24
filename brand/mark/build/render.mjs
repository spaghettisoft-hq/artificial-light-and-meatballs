// Rasterize SVG or HTML with Playwright chromium.
import { chromium } from "playwright";
export async function withPage(fn, opts = {}) {
  const b = await chromium.launch();
  try { return await fn(await (await b.newContext({ deviceScaleFactor: 1, ...opts })).newPage()); } finally { await b.close(); }
}
/** Render an SVG string to a transparent PNG buffer at exact pixel size. */
export async function shoot(page, svg, w, h = w, bg = "transparent") {
  await page.setViewportSize({ width: w, height: h });
  await page.setContent(`<!doctype html><style>*{margin:0}html,body{background:${bg}}svg{display:block;width:${w}px;height:${h}px}</style>${svg}`);
  return page.screenshot({ omitBackground: true });
}
/** Shrink a square PNG in halves, so every size shows the same drawing. Noise-based texture changes if redrawn small. */
export async function shrink(page, png, px) {
  const url = await page.evaluate(async ([src, to]) => {
    let img = await createImageBitmap(await (await fetch(src)).blob());
    const step = (size) => { const c = new OffscreenCanvas(size, size), x = c.getContext("2d"); x.imageSmoothingQuality = "high"; x.drawImage(img, 0, 0, size, size); return c; };
    while (img.width / 2 >= to) img = step(img.width / 2);
    if (img.width !== to) img = step(to);
    const blob = await img.convertToBlob({ type: "image/png" });
    return new Promise((ok) => { const r = new FileReader(); r.onload = () => ok(r.result); r.readAsDataURL(blob); });
  }, [`data:image/png;base64,${png.toString("base64")}`, px]);
  return Buffer.from(url.split(",")[1], "base64");
}
