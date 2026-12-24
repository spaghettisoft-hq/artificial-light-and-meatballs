import { type Browser, chromium } from "playwright-core";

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

/** Headless Chromium, set up to draw the same thing the same way every time. */
export function openBrowser(): Promise<Browser> {
  return chromium.launch({ args: SAME_EVERY_TIME });
}
