import { existsSync, readFileSync } from "node:fs";
import { expect, type Page, test } from "@playwright/test";

type Registry = { providers: { enabledByDefault: boolean }[] };
const registry = JSON.parse(readFileSync(new URL("../../../providers/registry.json", import.meta.url), "utf8")) as Registry;
/** CI has no clips, and then the page shows their stills. */
const hasClips = existsSync(new URL("../dist/media/table.mp4", import.meta.url));

/** Opens the page, and fails the test for whatever goes wrong on it. */
async function visit(page: Page): Promise<string[]> {
  const problems: string[] = [];
  page.on("pageerror", (error) => problems.push(error.message));
  page.on("response", (response) => {
    if (!response.ok() && response.status() !== 304 && (hasClips || !response.url().endsWith(".mp4"))) problems.push(`${response.status()} ${response.url()}`);
  });
  await page.goto("/");
  await expect(page.locator("html")).toHaveAttribute("data-ready", "");
  return problems;
}

test("a visitor loses a few dollars, and finds out what they could have saved", async ({ page }) => {
  const problems = await visit(page);
  // The thread of light has not left his lens yet.
  expect(await page.locator("#thread .lit").evaluate((path) => path instanceof SVGPathElement && Math.abs(Number.parseFloat(path.style.strokeDashoffset) - path.getTotalLength()) < 1)).toBe(true);
  const says = page.locator("#says");
  const hint = page.locator(".hint");
  // He shows once what the lever does. Clicking while that spin runs is ignored and keeps the pointer visible.
  await page.locator('#pull[aria-disabled="true"]').evaluate((button: HTMLButtonElement) => button.click());
  await expect(says).toHaveText("Nonna has three arms.");
  await expect(page.locator("#spent")).toHaveText("$1.18");
  await expect(hint).toHaveCSS("opacity", "1");

  await page.getByRole("button", { name: /^Pull it again/ }).press("Enter");
  await expect(says).toHaveText("The house took off instead.");
  await expect(page.locator("#tally")).toHaveText("2 clips, no film");
  await expect(page.locator("#spent")).toHaveText("$2.36");
  await expect(hint).toHaveCSS("opacity", "0");

  // His arm works, too.
  const arm = await page.locator("#lever").boundingBox();
  if (!arm) throw new Error("He has no arm.");
  await page.mouse.move(arm.x + arm.width / 2, arm.y + 20);
  await page.mouse.down();
  await page.mouse.move(arm.x + arm.width / 2, arm.y + 150, { steps: 8 });
  await page.mouse.up();
  await expect(says).toHaveText("The meatball is a lemon.");
  await expect(page.locator("#spent")).toHaveText("$3.54");

  await expect(page.locator("#straight")).toHaveText("$169.92");
  await expect(page.locator("#rough")).toHaveText("$17.70");
  const tries = page.getByLabel(/^Tries per shot/);
  await tries.press("ArrowRight");
  await tries.press("ArrowRight");
  await expect(page.locator("#times")).toHaveText("11.2× less");
  await tries.press("Home");
  await expect(page.locator("#times")).toHaveText("Straight wins");
  expect(problems).toEqual([]);
});

test("every provider is on it, and every link on the page goes somewhere", async ({ page }) => {
  await visit(page);
  await expect(page.locator(".pay li")).toHaveCount(registry.providers.filter(({ enabledByDefault }) => enabledByDefault).length + 1);
  await expect(page.locator(".pay li").filter({ hasText: "Higgsfield" }).locator("svg")).toBeVisible();
  const missing = await page.locator('a[href^="#"]').evaluateAll((links) => links.map((link) => link.getAttribute("href") ?? "").filter((href) => !document.querySelector(href)));
  expect(missing).toEqual([]);
  // The licenses have to go out with the page.
  const files = await page.locator('a:not([href^="#"]):not([href^="https:"])').evaluateAll((links) => links.map((link) => link.getAttribute("href") ?? ""));
  expect(files).toHaveLength(2);
  for (const file of files) {
    const answer = await page.request.get(file);
    expect([answer.status(), await answer.text()], file).toEqual([200, expect.stringMatching(/Permission is hereby granted, free of charge|PERMISSION & CONDITIONS/)]);
  }
  await expect(page.getByRole("link", { name: /Provided to the community by/ })).toHaveAttribute("href", "https://www.spaghettisoft.com/");
});

test("the app's window shows the step that is read, and the captions go through the writers' room", async ({ page }) => {
  await visit(page);
  for (const index of [0, 1, 2, 3]) {
    await page.locator(".step").nth(index).evaluate((step) => scrollTo({ top: scrollY + step.getBoundingClientRect().top, behavior: "instant" }));
    await expect(page.locator("#step-window [data-on]")).toHaveCount(1);
    await expect(page.locator("#step-window [data-step]").nth(index)).toHaveAttribute("data-on", "");
  }
  test.skip(!hasClips, "The clips aren't here.");
  const clip = page.locator("#table");
  await clip.scrollIntoViewIfNeeded();
  await page.getByRole("button", { name: /^Merge the best lines/ }).click();
  await expect.poll(() => clip.evaluate((video: HTMLVideoElement) => video.currentTime)).toBeGreaterThan(13.4);
  await expect(page.getByRole("button", { name: /^Merge the best lines/ })).toHaveAttribute("aria-current", "step");
});

test("it fits every width, and has one column where there is no room for two", async ({ page }) => {
  for (const width of [390, 834, 1200, 1728]) {
    await page.setViewportSize({ width, height: 900 });
    const problems = await visit(page);
    expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), `${width}`).toBeLessThanOrEqual(0);
    await expect(page.locator(".slot video, .slot img")).toHaveCount(width <= 900 ? 4 : 0);
    expect(problems, `${width}`).toEqual([]);
  }
  // Turning a tablet moves the clips to where they belong now.
  await page.setViewportSize({ width: 834, height: 1100 });
  await expect(page.locator(".slot video, .slot img")).toHaveCount(4);
});

/** The clips that move right now. */
const playing = (page: Page): Promise<string[]> =>
  page.locator("video").evaluateAll((clips) => clips.flatMap((clip) => (clip instanceof HTMLVideoElement && !clip.paused ? [clip.currentSrc.split("/").at(-1) ?? ""] : [])));

test("one button stops every clip, and so does asking for less motion while the page is open", async ({ page }) => {
  test.skip(!hasClips, "The clips aren't here.");
  await visit(page);
  await page.locator("#table-window").scrollIntoViewIfNeeded();
  const button = page.locator("#table-window + .pause");
  await expect.poll(() => playing(page)).toEqual(["table.mp4"]);
  await button.click();
  await expect(button).toHaveText("Play");
  expect(await playing(page)).toEqual([]);
  await button.click();
  await expect.poll(() => playing(page)).toEqual(["table.mp4"]);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await expect(button).toHaveText("Play");
  expect(await playing(page)).toEqual([]);
});

test("a clip that doesn't come leaves its still, and nothing to press", async ({ page }) => {
  await page.route("**/*.mp4", (route) => route.abort());
  for (const width of [390, 1200]) {
    await page.setViewportSize({ width, height: 900 });
    await visit(page);
    for (const selector of ["#table-window", ".step:nth-child(1)"]) {
      await page.locator(selector).evaluate((element) => scrollTo({ top: scrollY + element.getBoundingClientRect().top, behavior: "instant" }));
      await expect(page.locator(".pause:visible"), `${selector} at ${width}`).toHaveCount(0);
    }
    await page.getByRole("button", { name: /^Merge the best lines/ }).click();
    await expect(page.locator("#chapters [aria-current]")).toHaveCount(0);
  }
});

/** How far two boxes lie on each other, in both directions. */
const overlap = async (page: Page, one: string, other: string): Promise<boolean> => {
  const [a, b] = await Promise.all([page.locator(one).boundingBox(), page.locator(other).boundingBox()]);
  if (!a || !b) throw new Error(`${one} or ${other} isn't there.`);
  return a.x + a.width > b.x + 1 && b.x + b.width > a.x + 1 && a.y + a.height > b.y + 1 && b.y + b.height > a.y + 1;
};

test("no words lie on others, also with text at twice its size", async ({ page }) => {
  for (const width of [390, 834, 1200, 1728]) {
    for (const size of ["100%", "200%"]) {
      await page.setViewportSize({ width, height: 900 });
      await visit(page);
      await page.addStyleTag({ content: `html { font-size: ${size}; }` });
      const at = `${width} at ${size}`;
      expect(await page.evaluate(() => document.documentElement.scrollWidth - innerWidth), at).toBeLessThanOrEqual(0);
      for (const [one, other] of [["h1", ".head .acts"], ["h1", ".say"], ["h1", ".hint"], [".head .acts", ".hint"], ["header .name", "header nav"], ["header", "h1"], ["#copy", "#command"], [".bill:not(.rough)", ".bill.rough"], [".bill:not(.rough)", "#plates"], [".bill.rough", "#plates"]] as const)
        expect(await overlap(page, one, other), `${one} and ${other}, ${at}`).toBe(false);
      // The keys stay inside the page's edge, and nothing is wider than what it stands in.
      const edge = (await page.locator(".keys ul").boundingBox())?.x ?? 0;
      expect(await page.locator("kbd").evaluateAll((keys) => Math.min(...keys.map((key) => key.getBoundingClientRect().left))), at).toBeGreaterThanOrEqual(edge - 1);
      expect(await page.locator("h1, h2, h3, .lead, .bill b, .button, .keys b").evaluateAll((all) => all.filter((one) => one.scrollWidth > one.clientWidth + 1 && one.clientWidth > 0).map((one) => one.textContent)), at).toEqual([]);
    }
  }
});

test("nothing plays by itself for whoever asked for less motion", async ({ page }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await visit(page);
  for (const selector of ["#table", ".step:nth-child(2)"]) await page.locator(selector).evaluate((element) => scrollTo({ top: scrollY + element.getBoundingClientRect().top, behavior: "instant" }));
  expect(await playing(page)).toEqual([]);
  if (hasClips) {
    // Only the one that can be seen starts, and none of those behind it.
    await page.locator("#step-window + .pause").click();
    await expect.poll(() => playing(page)).toEqual(["cut.mp4"]);
    await page.locator("#step-window + .pause").click();
    expect(await playing(page)).toEqual([]);
  }
  // He doesn't pull it himself, either, and the pointer keeps still.
  await expect(page.locator(".hint")).toHaveCSS("animation-name", "none");
  await page.waitForTimeout(2_000);
  await expect(page.locator("#tally")).toHaveText("0 clips");
  await page.getByRole("button", { name: /^Pull the lever/ }).click();
  await expect(page.locator("#says")).toHaveText("Nonna has three arms.", { timeout: 2_000 });
});

test("switching to less motion before the auto-pull fires cancels it", async ({ page }) => {
  await visit(page);
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.waitForTimeout(2_000);
  await expect(page.locator("#tally")).toHaveText("0 clips");
});
