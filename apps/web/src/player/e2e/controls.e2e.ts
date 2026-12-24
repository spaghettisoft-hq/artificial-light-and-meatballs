import { expect, type Page, test, visit } from "./browser";
import { report } from "./probe";

async function open(page: Page, view = "demo"): Promise<void> {
  await visit(page, `/player-lab.html?view=${view}`, () => window.lab?.film !== undefined && window.lab.player.stats.loading === 0);
  await page.waitForTimeout(400);
  await page.mouse.click(5, 755);
}

/** Watches the frame and status on every display frame for a while. */
function watch(page: Page, ms: number): Promise<Array<{ frame: number; status: string; code: string }>> {
  return page.evaluate(async (time) => {
    const player = window.lab?.player;
    const seen: Array<{ frame: number; status: string; code: string }> = [];
    const end = performance.now() + time;
    while (player && performance.now() < end) {
      await new Promise(requestAnimationFrame);
      const front = document.querySelector(".alm-stage-picture [data-front]");
      const code = front instanceof HTMLVideoElement ? String(Math.floor(front.currentTime * 24)) : "";
      seen.push({ frame: player.frame, status: player.getState().status, code });
    }
    return seen;
  }, ms);
}

const seek = (page: Page, frame: number): Promise<void> =>
  page.evaluate((to) => window.lab?.player.seek(to), frame);
const frameNow = (page: Page): Promise<number> => page.evaluate(() => window.lab?.player.frame ?? -1);

test("J, K and L run it backwards, stop it and speed it up", async ({ page, browserName }) => {
  await open(page, "imported");
  await seek(page, 600);
  await page.waitForTimeout(300);
  const rates: Record<string, { framesASecond: number; pictures: number }> = {};
  for (const [name, keys] of [
    ["L", ["l"]],
    ["LL", ["l", "l"]],
    ["LLL", ["l", "l", "l"]],
    ["J", ["j"]],
    ["JJ", ["j", "j"]],
  ] as const) {
    await page.keyboard.press("k");
    await seek(page, 700);
    await page.waitForTimeout(200);
    for (const key of keys) await page.keyboard.press(key);
    await page.waitForTimeout(250);
    const seen = await watch(page, 1000);
    const travelled = (seen.at(-1)?.frame ?? 0) - (seen[0]?.frame ?? 0);
    rates[name] = { framesASecond: travelled, pictures: new Set(seen.map(({ code }) => code)).size };
  }
  await page.keyboard.press("k");
  report(browserName, "shuttle", rates);
  expect(rates.L?.framesASecond).toBeGreaterThan(21);
  expect(rates.L?.framesASecond).toBeLessThan(27);
  expect(rates.LL?.framesASecond).toBeGreaterThan(44);
  expect(rates.LLL?.framesASecond).toBeGreaterThan(88);
  expect(rates.J?.framesASecond).toBeLessThan(-21);
  expect(rates.JJ?.framesASecond).toBeLessThan(-44);
  // Backwards is made of single jumps, and has to look like motion all the same.
  expect(rates.J?.pictures).toBeGreaterThan(14);
  const stopped = await frameNow(page);
  await page.waitForTimeout(200);
  expect(await frameNow(page)).toBe(stopped);
});

test("in and out points hold playback between them, and a loop never leaves", async ({ page, browserName }) => {
  await open(page, "cuts");
  await seek(page, 60);
  await page.keyboard.press("i");
  await seek(page, 95);
  await page.keyboard.press("o");
  await seek(page, 70);
  await page.keyboard.press("Space");
  await page.waitForTimeout(1700);
  expect(await page.evaluate(() => window.lab?.player.getState().status)).toBe("ended");
  expect(await frameNow(page)).toBe(95);
  await page.evaluate(() => window.lab?.player.loop({ at: 60, frames: 36 }));
  await page.keyboard.press("Space");
  await page.waitForTimeout(200);
  const late = await page.evaluate(() => window.lab?.player.stats.late ?? 0);
  const seen = await watch(page, 5000);
  const laps = seen.filter(({ frame }, i) => frame < (seen[i - 1]?.frame ?? 0)).length;
  const lateNow = (await page.evaluate(() => window.lab?.player.stats.late ?? 0)) - late;
  report(browserName, "loop of 1.5 s across a cut", { laps, lateDisplayFrames: lateNow });
  expect(seen.every(({ frame }) => frame >= 60 && frame <= 95)).toBe(true);
  expect(seen.every(({ status }) => status === "playing")).toBe(true);
  expect(laps).toBeGreaterThanOrEqual(3);
  expect(lateNow).toBeLessThanOrEqual(2);
  await page.keyboard.press("x");
  expect(await page.evaluate(() => window.lab?.player.getState().range)).toBeUndefined();
});

test("a presentation waits at each cue until it is told to go on", async ({ page }) => {
  await open(page, "slides");
  const status = (): Promise<string | undefined> => page.evaluate(() => window.lab?.player.getState().status);
  await page.keyboard.press("Space");
  const cues = await page.evaluate(() => window.lab?.film.cues.map(({ at }) => at) ?? []);
  expect(cues).toHaveLength(3);
  for (const cue of cues) {
    await expect.poll(status, { timeout: 9000 }).toBe("waiting");
    expect(await frameNow(page)).toBe(cue);
    await page.waitForTimeout(250);
    expect(await frameNow(page)).toBe(cue);
    await page.keyboard.press("Space");
    await expect.poll(status).toBe("playing");
  }
  await expect.poll(status, { timeout: 9000 }).toBe("ended");
});

test("full screen fills the window with the picture and comes back", async ({ page, browserName }) => {
  await open(page);
  const width = (): Promise<number> => page.evaluate(() => document.querySelector(".alm-stage-frame")?.getBoundingClientRect().width ?? 0);
  const before = await width();
  await page.keyboard.press("f");
  await page.waitForTimeout(700);
  const size = await page.evaluate(() => ({ w: innerWidth, h: innerHeight, real: document.fullscreenElement !== null }));
  expect(await width()).toBeCloseTo(Math.min(size.w, (size.h * 16) / 9), 0);
  await page.keyboard.press("f");
  await page.waitForTimeout(700);
  expect(await width()).toBeCloseTo(before, 0);
  report(browserName, "full screen", { fromBrowser: size.real });
});

test("house lights dim everything but the picture and come up when the mouse moves", async ({ page }) => {
  await open(page);
  await page.keyboard.press("Shift+F");
  await page.waitForTimeout(1300);
  const lights = page.locator(".alm-house-lights");
  const level = (): Promise<number> => lights.evaluate((element) => Number(getComputedStyle(element).opacity));
  expect(await level()).toBeGreaterThan(0.9);
  const cut = await lights.evaluate((element) => element.style.clipPath);
  expect(cut).toContain("evenodd");
  // The front row is in its seats, under the picture and never over it.
  const row = page.locator(".alm-seats");
  await expect.poll(() => row.locator(".alm-seat").last().evaluate((element) => new DOMMatrix(getComputedStyle(element).transform).f)).toBeLessThan(10);
  await page.mouse.move(300, 300);
  await page.mouse.move(340, 320);
  await page.waitForTimeout(600);
  expect(await level()).toBeLessThan(0.6);
  await page.keyboard.press("Escape");
  await expect(lights).toHaveCount(0);
  await expect(row).toHaveCount(0);
});
