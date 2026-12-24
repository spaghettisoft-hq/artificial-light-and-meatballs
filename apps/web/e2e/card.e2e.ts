import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, type Page, test } from "../src/test/browser";
import { base, launch } from "./studio";
import { DEVICES } from "./thumb";

/** He draws around a place, given in parts of the picture. `turns` says how far he gets. */
async function circle(page: Page, x: number, y: number, turns = 1): Promise<void> {
  const box = await page.locator("[data-picture]").boundingBox();
  if (!box) throw new Error("There is no picture.");
  const at = (t: number): [number, number] => [box.x + box.width * (x + 0.08 * Math.cos(t * 2 * Math.PI)), box.y + box.height * (y + 0.14 * Math.sin(t * 2 * Math.PI))];
  await page.mouse.move(...at(0));
  await page.mouse.down();
  for (let step = 1; step <= 24 * turns; step += 1) await page.mouse.move(...at(step / 24));
  if (turns === 1) await page.mouse.up();
}
const open = async (page: Page, scene: string): Promise<void> => {
  await page.goto(`${base()}/e2e/card.html?scene=${scene}`);
  await expect(page.locator("[data-picture] svg")).toBeVisible();
};
const marks = (page: Page) => page.locator("[data-mark]").evaluateAll((all) => all.map((each) => `${each.getAttribute("data-mark")} ${each.getAttribute("data-shape")}`));
const said = (page: Page) => page.locator("li").evaluateAll((all) => all.map((each) => [each.textContent, each.getAttribute("data-marks")]));
const now = (page: Page) => page.evaluate(() => window.now());
const hear = (page: Page, text: string, from: number, to: number) => page.evaluate((heard) => window.hear(heard), { id: text, text, from, to });

test("a mark and its sentence stay together when he talks fast and draws twice", async ({ page }) => {
  await open(page, randomUUID());
  const start = await now(page);
  await circle(page, 0.3, 0.5);
  const middle = await now(page);
  await circle(page, 0.7, 0.4);
  expect(await marks(page)).toEqual(["1 circle", "2 circle"]);
  // The words come later, all in one phrase, with a second sentence that begins just before the second mark.
  const first = "This is a radio.";
  const second = "And this one sweats.";
  const each = (middle - start) / (first.length + 2);
  await hear(page, `${first} ${second}`, start, start + each * (first.length + 1 + second.length));
  expect(await said(page)).toEqual([[first, "1"], [second, "2"]]);
  await page.reload();
  await expect(page.locator("[data-mark]")).toHaveCount(2);
  expect(await said(page)).toEqual([[first, "1"], [second, "2"]]);
});

test("nothing he said or drew is gone after the browser is killed in the middle of a circle", async ({ playwright, browserName }) => {
  test.skip(browserName !== "chromium", "WebKit's processes cannot be told apart to kill them.");
  const profile = mkdtempSync(join(tmpdir(), "alm-kill-"));
  const scene = randomUUID();
  try {
    const context = await launch(playwright[browserName], profile);
    const page = await context.newPage();
    await open(page, scene);
    const start = await now(page);
    await circle(page, 0.3, 0.5);
    expect(await hear(page, "This is a radio.", start, await now(page))).toBe(true);
    await circle(page, 0.7, 0.4, 0.86);
    // Long enough for a disk to answer, with the pen still down.
    await page.waitForTimeout(100);
    for (const pid of execFileSync("pgrep", ["-f", profile], { encoding: "utf8" }).trim().split("\n")) {
      try {
        process.kill(Number(pid), "SIGKILL");
      } catch {
        // It went down with its parent.
      }
    }
    await context.close().catch(() => undefined);

    const again = await launch(playwright[browserName], profile);
    const after = await again.newPage();
    await open(after, scene);
    await expect.poll(() => marks(after)).toEqual(["1 circle", "2 circle"]);
    // The half circle is right after his only sentence, so it is about that too.
    expect(await said(after)).toEqual([["This is a radio.", "1,2"]]);
    await again.close();
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test("a press isn't a mark", async ({ page }) => {
  await open(page, randomUUID());
  await page.locator("[data-picture]").click();
  await expect(page.locator("body[data-pressed]")).toBeAttached();
  expect(await marks(page)).toEqual([]);
});

test.describe("on his phone", () => {
  test.use({ viewport: DEVICES.phone, hasTouch: true, isMobile: true });

  test("a finger draws on the picture, and the page stays where it is", async ({ page, browserName }) => {
    test.skip(browserName !== "chromium", "Only Chromium can be told to drag a finger.");
    await open(page, randomUUID());
    const box = await page.locator("[data-picture]").boundingBox();
    if (!box) throw new Error("There is no picture.");
    const finger = await page.context().newCDPSession(page);
    const touch = (type: string, x?: number, y?: number) => finger.send("Input.dispatchTouchEvent", { type: type as "touchStart", touchPoints: x === undefined || y === undefined ? [] : [{ x, y }] });
    // Down an arrow, the way that scrolls anywhere else.
    await touch("touchStart", box.x + 60, box.y + 170);
    for (let step = 1; step <= 12; step += 1) await touch("touchMove", box.x + 60 + step * 8, box.y + 170 - step * 11);
    await touch("touchEnd");
    expect(await marks(page)).toEqual(["1 arrow"]);

    // The side of his hand comes down while he draws, moves, and goes again. The line is still his finger's.
    const [mine, palm] = [{ x: box.x + 200, y: box.y + 60, id: 1 }, { x: box.x + 330, y: box.y + 190, id: 2 }];
    const two = (type: string, ...touchPoints: { x: number; y: number; id: number }[]) => finger.send("Input.dispatchTouchEvent", { type: type as "touchStart", touchPoints });
    await two("touchStart", mine);
    await two("touchMove", { ...mine, x: mine.x + 30 });
    await two("touchStart", { ...mine, x: mine.x + 30 }, palm);
    await two("touchMove", { ...mine, x: mine.x + 60 }, { ...palm, y: palm.y - 9 });
    // A finger that is no longer in the list has gone.
    await two("touchMove", { ...mine, x: mine.x + 70 });
    await two("touchMove", { ...mine, x: mine.x + 90 });
    await two("touchEnd");
    expect(await marks(page)).toEqual(["1 arrow", "2 arrow"]);
    const line = await page.locator('[data-mark="2"] .ink-line').getAttribute("d");
    const [xs, ys] = [0, 1].map((at) => (line?.split("M")[1] ?? "").split("L").map((each) => Number(each.split(" ")[at]) * (box.width / 1000)));
    expect([Math.round(Math.min(...(xs ?? []))), Math.round(Math.max(...(xs ?? []))), Math.round(Math.max(...(ys ?? [])))]).toEqual([200, 290, 60]);
    expect(await page.locator("main").evaluate((each) => each.scrollTop)).toBe(0);
  });
});

test("keeps up with his hand, also when the picture is full of marks", async ({ page }) => {
  await open(page, randomUUID());
  for (let index = 0; index < 12; index += 1) await circle(page, 0.12 + 0.07 * index, 0.3 + 0.4 * (index % 2));
  const box = await page.locator("[data-picture]").boundingBox();
  if (!box) throw new Error("There is no picture.");
  await page.evaluate(() => {
    const ink = document.querySelector(".ink");
    const took: number[] = [];
    let began = 0;
    ink?.addEventListener("pointermove", () => (began = performance.now()), { capture: true });
    document.addEventListener("pointermove", () => took.push(performance.now() - began));
    Object.assign(window, { took });
  });
  await page.mouse.move(box.x + 40, box.y + 60);
  await page.mouse.down();
  // A long scribble, of more points than anybody draws.
  for (let step = 0; step < 400; step += 1) await page.mouse.move(box.x + 40 + step * 1.7, box.y + 200 + 90 * Math.sin(step / 7));
  await page.mouse.up();
  expect((await marks(page)).at(-1)).toBe("13 scribble");
  const slow = await page.evaluate(() => (window as unknown as { took: number[] }).took.sort((a, b) => a - b).at(-20) ?? 0);
  console.log(`a move takes ${slow.toFixed(1)} ms at worst, but for the slowest 20 of 400`);
  // A screen shows 120 pictures a second at most.
  expect(slow).toBeLessThan(8);
});
