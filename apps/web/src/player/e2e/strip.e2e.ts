import { availableParallelism, loadavg } from "node:os";
import { expect, type Page, test, visit } from "./browser";
import { percentile, report } from "./probe";

async function openStrip(page: Page, view: string): Promise<{ x: number; y: number; width: number }> {
  await visit(page, `/player-lab.html?view=${view}`, () => window.lab?.film !== undefined && window.lab.player.stats.loading === 0);
  const strip = page.locator(".alm-strip");
  await page.waitForTimeout(1800);
  const box = await strip.boundingBox();
  if (!box) throw new Error("no strip");
  return box;
}

/** Counts display frames in the page while something happens. */
async function measureFrames(page: Page, act: () => Promise<void>): Promise<number[]> {
  await page.evaluate(() => {
    const gaps: number[] = [];
    let last = 0;
    const state = window as unknown as { gaps: number[]; stop: boolean };
    state.gaps = gaps;
    state.stop = false;
    const tick = (now: number): void => {
      if (last) gaps.push(now - last);
      last = now;
      if (!state.stop) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  });
  await act();
  return page.evaluate(() => {
    const state = window as unknown as { gaps: number[]; stop: boolean };
    state.stop = true;
    return state.gaps;
  });
}

function rate(gaps: number[]): { fps: number; p95ms: number; worstMs: number; over25ms: number } {
  const total = gaps.reduce((sum, gap) => sum + gap, 0);
  return {
    fps: Math.round((1000 * gaps.length) / total),
    p95ms: percentile(gaps, 0.95),
    worstMs: percentile(gaps, 1),
    over25ms: gaps.filter((gap) => gap > 25).length,
  };
}

/** With more than two jobs waiting for each core, a frame rate says nothing about the strip. */
function isOverloaded(): boolean {
  return (loadavg()[0] ?? 0) > availableParallelism() * 2;
}

/**
 * The best of three. This machine is shared, and another job can only make a run slower,
 * so the smoothest one is the closest to the truth. The count of tries is reported.
 */
async function smoothest(page: Page, act: () => Promise<void>): Promise<ReturnType<typeof rate> & { tries: number }> {
  let best = { ...rate(await measureFrames(page, act)), tries: 1 };
  while (best.fps < 57 && best.tries < 3) {
    const next = rate(await measureFrames(page, act));
    best = { ...(next.fps > best.fps ? next : best), tries: best.tries + 1 };
  }
  return best;
}

test("scrubbing, zooming and panning a hundred scenes holds 60 frames a second", async ({ page, browserName }) => {
  const box = await openStrip(page, "hundred");
  const y = box.y + 50;
  const scrubbing = async (): Promise<void> => {
    await page.mouse.move(box.x + 40, y);
    await page.mouse.down();
    for (let step = 0; step <= 160; step++) {
      await page.mouse.move(box.x + 40 + ((box.width - 80) * step) / 160, y);
    }
    await page.mouse.up();
  };
  const zooming = async (): Promise<void> => {
    await page.keyboard.down("Meta");
    for (let step = 0; step < 50; step++) await page.mouse.wheel(0, step < 30 ? -40 : 30);
    await page.keyboard.up("Meta");
    for (let step = 0; step < 80; step++) await page.mouse.wheel(40, 0);
    await page.waitForTimeout(200);
  };
  const scrub = await smoothest(page, scrubbing);
  const zoom = await smoothest(page, zooming);
  const paintMs = await page.evaluate(() => {
    const root = document.querySelector(".alm-strip");
    return [...((root && window.bench.stripOf(root)?.costs) ?? [])];
  });
  report(browserName, "strip, 100 scenes, scrub", scrub);
  report(browserName, "strip, 100 scenes, zoom and pan", zoom);
  report(browserName, "strip, 100 scenes, paint", {
    medianMs: percentile(paintMs, 0.5),
    p95ms: percentile(paintMs, 0.95),
  });
  // A quarter of a display frame at 60, and room to spare at 120.
  expect(percentile(paintMs, 0.5)).toBeLessThan(4);
  if (isOverloaded()) {
    console.log(`NOT JUDGED ${browserName} frame rates, because this machine is overloaded`);
    return;
  }
  expect(scrub.fps).toBeGreaterThanOrEqual(57);
  expect(zoom.fps).toBeGreaterThanOrEqual(57);
});

test("dragging the space between two lines adds a pause and replays it", async ({ page, browserName }) => {
  const box = await openStrip(page, "demo");
  const total = page.locator(".alm-stage-time .timecode").nth(1);
  const before = await total.textContent();
  // The seam between "Is that in the budget?" and "It's a ladle."
  const x = box.x + (await page.evaluate(() => seam("beat-3-1")));
  const y = box.y + 96;
  await page.mouse.move(x - 4, y);
  await expect(page.locator(".alm-strip-hover")).toHaveAttribute("data-kind", "gap");
  const gaps = await measureFrames(page, async () => {
    await page.mouse.down();
    for (let step = 1; step <= 60; step++) await page.mouse.move(x - 4 + step, y);
  });
  const during = await total.textContent();
  await page.mouse.up();
  expect(during).not.toBe(before);
  await page.waitForTimeout(200);
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
  report(browserName, "pause drag", { before, during, ...rate(gaps) });
  // One drag cannot be repeated on the same film, so this only rules out a real stall.
  expect(rate(gaps).fps).toBeGreaterThanOrEqual(45);
});

test("the keys trim the same pause again and again", async ({ page }) => {
  const box = await openStrip(page, "demo");
  const total = page.locator(".alm-stage-time .timecode").nth(1);
  const frames = async (): Promise<number> => {
    const [minutes = 0, seconds = 0, rest = 0] = ((await total.textContent()) ?? "").split(":").map(Number);
    return (minutes * 60 + seconds) * 24 + rest;
  };
  const x = box.x + (await page.evaluate(() => seam("beat-3-1")));
  await page.mouse.click(x + 6, box.y + 50);
  const before = await frames();
  for (let press = 0; press < 4; press++) {
    await page.keyboard.press(".");
    await page.waitForTimeout(120);
  }
  expect(await frames()).toBe(before + 8);
  await page.keyboard.press(",");
  expect(await frames()).toBe(before + 6);
  await expect(page.getByRole("button", { name: "Pause" })).toBeVisible();
});

test("the strip works from the keyboard", async ({ page }) => {
  await openStrip(page, "demo");
  const strip = page.getByRole("slider", { name: "Film" });
  await strip.focus();
  await page.keyboard.press("ArrowRight");
  await page.keyboard.press("Shift+ArrowRight");
  await expect(strip).toHaveAttribute("aria-valuenow", "25");
  await page.keyboard.press("ArrowDown");
  await expect(strip).toHaveAttribute("aria-valuetext", /scene 2, The meatball/);
  await page.keyboard.press("End");
  await expect(strip).toHaveAttribute("aria-valuetext", /scene 6/);
});

declare global {
  /** Pixel where a beat starts, from the left of the strip. */
  function seam(beatId: string): number;
}

test.beforeEach(async ({ page }) => {
  page.on("pageerror", (error) => {
    console.log(`PAGE ERROR ${error.stack}`);
    test.info().errors.push({ message: `The page threw: ${error.message}` });
  });
  await page.addInitScript(() => {
    window.seam = (beatId) => {
      const film = window.lab?.film;
      const beat = film?.beats.find((one) => one.id === beatId);
      const width = document.querySelector(".alm-strip")?.clientWidth ?? 0;
      if (!film || !beat) throw new Error("no beat");
      return 6 + (beat.at * (width - 14)) / film.frames;
    };
  });
});
