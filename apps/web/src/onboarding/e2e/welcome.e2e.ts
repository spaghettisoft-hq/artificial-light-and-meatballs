import { join } from "node:path";
import { expect, type Page } from "../../test/browser";
import { button, heading, test } from "./studio";

/** The key that ALM takes for Command. It goes by what the browser says it runs on, and WebKit says a Mac on Linux too. */
const modOf = (page: Page) => page.evaluate(() => (/Mac|iPhone|iPad/.test(navigator.userAgent) ? "Meta" : "Control"));
const LINE = "Are you eating?";
const WELCOME_HEADING = "Make the film before you pay for a clip.";

/** Where a 16:9 picture is on the screen, without the black around it. */
const whereDrawn = (element: Element): { top: number; height: number } => {
  const { top, width, height } = element.getBoundingClientRect();
  const room = height - Number.parseFloat(getComputedStyle(element).paddingBottom);
  const drawn = Math.min(room, (width * 9) / 16);
  return { top: top + (room - drawn) / 2, height: drawn };
};
/** What the camera shows of the picture right now. */
const scale = (page: Page) => page.locator(".alm-stage-picture img").first().evaluate((image) => {
  let all = 1;
  for (let each: Element | null = image; each && !each.classList.contains("alm-stage-picture"); each = each.parentElement) all *= new DOMMatrix(getComputedStyle(each).transform).a;
  return all;
});

test("a new studio opens on a film that can be changed at once, and it is on Home in the end", async ({ page, studio }) => {
  await page.goto(studio.url);
  await expect(page).toHaveURL(/\/welcome$/);
  await heading(page, WELCOME_HEADING);
  expect(await studio.place()).toBeNull();
  const before = await page.locator(".welcome-preview").evaluate(whereDrawn);
  await page.keyboard.press("Enter");
  await heading(page, "Move in on it.");
  // The picture they chose becomes the film where it is.
  const after = await page.locator(".alm-stage-frame").evaluate(whereDrawn);
  expect(Math.abs(after.top - before.top)).toBeLessThan(2);
  expect(Math.abs(after.height - before.height)).toBeLessThan(2);
  await expect(page.locator(".alm-caption")).toHaveText(LINE);
  await expect.poll(() => scale(page)).toBeCloseTo(1, 1);

  // The cat is on the right. The film goes there by itself, from its first frame.
  const picture = button(page, /^The picture\./);
  const box = await picture.boundingBox();
  if (!box) throw new Error("There is no picture.");
  await picture.click({ position: { x: box.width * 0.7, y: box.height * 0.45 } });
  await expect.poll(() => scale(page)).toBeGreaterThan(2.1);
  expect(Math.round((await scale(page)) * 10) / 10).toBe(2.2);
  await expect.poll(async () => (await studio.line())?.move?.to.w).toBe(0.45);
  const to = (await studio.line())?.move?.to;
  // A mouse is on a whole pixel.
  expect(to?.x).toBeCloseTo(0.475, 2);
  expect(to?.y).toBeCloseTo(0.225, 2);

  const line = page.getByRole("textbox", { name: "Line" });
  await line.evaluate((field: HTMLTextAreaElement) => {
    field.focus();
    field.setSelectionRange(field.value.length, field.value.length);
  });
  await page.keyboard.type(" Meow.");
  await expect(page.locator(".alm-caption")).toHaveText(`${LINE} Meow.`);
  await button(page, "Hold it longer").click();
  await expect(page.locator(".welcome-hold .data")).toHaveText("0:04:00");
  await page.keyboard.press(`${await modOf(page)}+z`);
  await expect(page.locator(".welcome-hold .data")).toHaveText("0:03:00");
  await page.keyboard.press(`${await modOf(page)}+z`);
  await expect(line).toHaveValue(LINE);
  await expect.poll(async () => await studio.line()).toMatchObject({ line: LINE, advance: { frames: 72 } });

  await button(page, "Continue").click();
  await heading(page, "Grow it to three scenes.");
  await button(page, "I’ll write them").click();
  await heading(page, "This is your rough cut.");
  // The last edit played it, and Space would stop that.
  await expect(page.locator(".projectionist")).toHaveAttribute("data-state", "looking");
  await page.keyboard.press("Space");
  await expect(page.locator(".projectionist")).toHaveAttribute("data-state", "projecting");
  await button(page, "This is the shot").click();
  await heading(page, "Shoot the final take.");
  await button(page, "Skip for now").click();
  await expect(page).toHaveURL(`${studio.url}/`);
  await expect(page.getByRole("link", { name: "Are You Eating?" }).first()).toBeVisible();
  await expect.poll(studio.place).toMatchObject({ status: "done", passed: ["writer", "shoot"] });
  // Only the picture gets a small copy of itself later, which nobody waited for.
  const jobs = [...(await studio.all("job")), ...(await studio.all("job", (await studio.place())?.projectId))];
  expect(jobs.filter(({ data }) => data.type !== "derive")).toEqual([]);
  await page.reload();
  await expect(page).toHaveURL(`${studio.url}/`);
});

test("sample scenes grow Are You Eating? to three playable scenes without an LLM", async ({ page, studio }, info) => {
  await page.setViewportSize({ width: 1200, height: 820 });
  await page.goto(studio.url);
  await heading(page, WELCOME_HEADING);
  if (process.env.ALM_SHOTS) await page.screenshot({ path: join(process.env.ALM_SHOTS, `${info.project.name}-welcome.png`) });
  await button(page, /^Use this one/).click();
  await heading(page, "Move in on it.");
  await button(page, /^The picture\./).click({ position: { x: 300, y: 200 } });
  await button(page, /^Continue/).click();
  await heading(page, "Grow it to three scenes.");
  await button(page, "Use sample scenes").click();
  await heading(page, "This is your rough cut.");
  await expect(page.getByRole("textbox", { name: "Line" })).toHaveCount(3);
  if (process.env.ALM_SHOTS) await page.screenshot({ path: join(process.env.ALM_SHOTS, `${info.project.name}-rough-cut.png`) });
  const sceneTitles = async () =>
    (await studio.inFilm("scene"))
      .toSorted((a, b) => (a.data.order < b.data.order ? -1 : 1))
      .map(({ data }) => data.title);
  await expect.poll(sceneTitles).toEqual(["The call", "Launch", "The knock"]);
  expect(await studio.jobs("write")).toEqual([]);

  // Undoing sample scenes returns to Writer, and retrying restores all three scenes cleanly in the studio.
  await page.keyboard.press(`${await modOf(page)}+z`);
  await heading(page, "Grow it to three scenes.");
  await expect.poll(sceneTitles).toEqual(["The call"]);
  await button(page, "Use sample scenes").click();
  await heading(page, "This is your rough cut.");
  await expect.poll(sceneTitles).toEqual(["The call", "Launch", "The knock"]);
  await page.reload();
  await heading(page, "This is your rough cut.");
  await expect.poll(sceneTitles).toEqual(["The call", "Launch", "The knock"]);
});

test("two windows clicking Use sample scenes with a delayed upload stay on Rough Cut with three scenes", async ({ page, studio }) => {
  await page.goto(studio.url);
  await button(page, /^Use this one/).click();
  await heading(page, "Move in on it.");
  await button(page, /^The picture\./).click({ position: { x: 300, y: 200 } });
  await button(page, /^Continue/).click();
  await heading(page, "Grow it to three scenes.");
  await expect.poll(async () => (await studio.place())?.at).toBe("writer");

  const other = await page.context().newPage();
  await other.goto(`${studio.url}/welcome`);
  await heading(other, "Grow it to three scenes.");

  let releaseOther: (() => void) | undefined;
  const paused = new Promise<void>((resolve) => {
    releaseOther = resolve;
  });
  let held = false;
  await other.route("**/api/uploads", async (route) => {
    held = true;
    await paused;
    await route.continue();
  });

  await button(other, "Use sample scenes").click();
  await expect.poll(() => held).toBe(true);
  await button(page, "Use sample scenes").click();
  await heading(page, "This is your rough cut.");
  releaseOther?.();
  await heading(other, "This is your rough cut.");
  await expect.poll(async () => (await studio.place())?.at).toBe("iterate");
  const sceneTitles = async () =>
    (await studio.inFilm("scene"))
      .toSorted((a, b) => (a.data.order < b.data.order ? -1 : 1))
      .map(({ data }) => data.title);
  await expect.poll(sceneTitles).toEqual(["The call", "Launch", "The knock"]);

  // After undoing sample scenes, concurrent retries from two windows stay idempotent (3 scenes, never 5).
  await page.keyboard.press(`${await modOf(page)}+z`);
  await heading(page, "Grow it to three scenes.");
  await heading(other, "Grow it to three scenes.");
  await expect.poll(sceneTitles).toEqual(["The call"]);

  await other.unroute("**/api/uploads");
  let releaseChanges: (() => void) | undefined;
  const bothChanges = new Promise<void>((resolve) => {
    releaseChanges = resolve;
  });
  let heldChanges = 0;
  const holdChange = async (route: Parameters<Parameters<Page["route"]>[1]>[0]) => {
    if (route.request().method() === "POST") {
      heldChanges += 1;
      await bothChanges;
    }
    await route.continue();
  };
  await page.route("**/api/changes", holdChange);
  await other.route("**/api/changes", holdChange);

  await Promise.all([button(page, "Use sample scenes").click(), button(other, "Use sample scenes").click()]);
  await expect.poll(() => heldChanges).toBe(2);
  releaseChanges?.();
  await heading(page, "This is your rough cut.");
  await heading(other, "This is your rough cut.");
  await expect.poll(async () => (await studio.place())?.at).toBe("iterate");
  await expect.poll(sceneTitles).toEqual(["The call", "Launch", "The knock"]);
  await other.close();
});

test("their own picture is the first scene, and a crash loses neither it nor the place", async ({ page, studio }) => {
  await page.goto(studio.url);
  await heading(page, WELCOME_HEADING);
  await page.getByLabel("A picture of yours").setInputFiles(join(import.meta.dirname, "../../../../../brand/mark/c/icon.png"));
  await heading(page, "Move in on it.");
  const [film] = await studio.all("project");
  const files = async () => [...(await studio.all("asset")), ...(await studio.all("asset", film?.id))];
  // The page has it first, and the studio a moment later.
  await expect.poll(async () => {
    const [scene] = await studio.all("scene", film?.id);
    return (await files()).find(({ id }) => id === scene?.data.frameAssetId)?.data.name;
  }).toBe("icon.png");
  expect((await files()).find(({ data }) => data.name === "The call.webp")?.data.rights).toBe("cleared");

  await page.getByRole("textbox", { name: "Line" }).fill("Smile.");
  // No goodbye: the page is gone while the words are on their way.
  await page.goto("about:blank");
  await page.goto(studio.url);
  await page.goto(`${studio.url}/welcome`);
  await heading(page, "Move in on it.");
  await expect(page.getByRole("textbox", { name: "Line" })).toHaveValue("Smile.");
  await expect(button(page, "Continue")).toBeEnabled();
  expect(await studio.all("project")).toHaveLength(1);
});

test("a film whose id was written down and no more is made at the next start, once", async ({ page, studio }) => {
  const projectId = "0198a5b0-0000-7000-8000-00000000f11a";
  const onboarding = { version: 1, status: "open", at: "picture", projectId, passed: [] };
  const answer = await fetch(`${studio.url}/api/settings`, { method: "PATCH", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body: JSON.stringify({ onboarding }) });
  expect(answer.ok).toBe(true);
  // Two windows at once, as after a crash that took both.
  const other = await page.context().newPage();
  await Promise.all([page.goto(`${studio.url}/welcome`), other.goto(`${studio.url}/welcome`)]);
  await expect.poll(async () => (await studio.all("project")).map(({ id }) => id)).toEqual([projectId]);
  await expect.poll(async () => (await studio.all("beat", projectId)).length).toBe(1);
  await expect(page.locator(".alm-caption")).toHaveText(LINE);
  await expect(other.locator(".alm-caption")).toHaveText(LINE);
  await expect(page.locator(".lost-words")).toHaveCount(0);
  await expect(other.locator(".lost-words")).toHaveCount(0);
  await other.close();
});

test("fits every width, and the light ends where the screen begins", async ({ page, studio }, info) => {
  await page.goto(studio.url);
  await button(page, /^Use this one/).click();
  await heading(page, "Move in on it.");
  for (const [width, height] of [[390, 844], [834, 1112], [1200, 820], [1728, 1080]] as const) {
    await page.setViewportSize({ width, height });
    // The step's own button is there without scrolling at any size.
    await expect(button(page, "Hold it longer")).toBeInViewport();
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth && (document.querySelector(".welcome")?.scrollWidth ?? 0) <= innerWidth), `${width}`).toBe(true);
    const [canvas, light] = await Promise.all([page.locator(".welcome-canvas").boundingBox(), page.locator(".welcome-projector").boundingBox()]);
    if (light) {
      expect(light.x + light.width).toBeLessThanOrEqual((canvas?.x ?? 0) + 0.5);
      await expect(page.locator(".welcome-projector")).toHaveCSS("overflow", "hidden");
    }
    await page.keyboard.press("Space");
    await page.waitForTimeout(500);
    await info.attach(`${width}`, { body: await page.screenshot(process.env.ALM_SHOTS ? { path: join(process.env.ALM_SHOTS, `${info.project.name}-${width}.png`) } : {}), contentType: "image/png" });
    await page.keyboard.press("Space");
  }
  // On a phone the film is above what there is to do.
  await page.setViewportSize({ width: 390, height: 844 });
  const [film, guide] = await Promise.all([page.locator(".welcome-canvas").boundingBox(), page.locator(".welcome-guide").boundingBox()]);
  expect(film?.y).toBe(0);
  expect(guide?.y).toBeGreaterThanOrEqual(film?.height ?? 0);
});

test("moves nothing for whoever asked for less motion", async ({ page, studio }) => {
  await page.emulateMedia({ reducedMotion: "reduce" });
  await page.goto(studio.url);
  await heading(page, WELCOME_HEADING);
  const running = () => page.locator(".projectionist").evaluate((drawing) => drawing.getAnimations({ subtree: true }).length);
  expect(await running()).toBe(0);
  await page.emulateMedia({ reducedMotion: "no-preference" });
  await expect.poll(running).toBeGreaterThan(0);
});
