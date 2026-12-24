import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch } from "../../../e2e/studio";
import { type BrowserContext, expect, type Page, test } from "../../test/browser";
import { box, kill, open, pretend, URL_ } from "./talk";

/*
 * The browser dies, as when the power goes, at the worst moments there are. A browser writes localStorage to
 * the disk seconds late, so each of these once lost words, or can.
 */

test.beforeEach(({ browserName }) => {
  test.skip(browserName !== "chromium", "WebKit's processes cannot be told apart to kill them.");
});

let profile = "";
const running: BrowserContext[] = [];
test.beforeEach(() => {
  profile = mkdtempSync(join(tmpdir(), `alm-memo-${randomUUID()}`));
});
test.afterEach(async () => {
  for (const context of running.splice(0)) await context.close().catch(() => undefined);
  rmSync(profile, { recursive: true, force: true });
});

/** Opens ALM as he left it. */
async function start(playwright: { chromium: Parameters<typeof launch>[0] }): Promise<Page> {
  const context = await launch(playwright.chromium, profile);
  running.push(context);
  await pretend(context);
  const page = await context.newPage();
  await open(page);
  return page;
}
async function die(): Promise<void> {
  kill(profile);
  for (const context of running.splice(0)) await context.close().catch(() => undefined);
}
async function talk(page: Page, phrase: number): Promise<void> {
  await page.getByRole("button", { name: "Talk", exact: true }).click();
  await page.waitForFunction(() => window.isOpen());
  await page.evaluate((index) => window.speak(index), phrase);
}
const hush = (page: Page) => page.getByRole("button", { name: "Stop listening" }).click();
/** Long enough for anything that would still land. */
const calm = (page: Page) => page.waitForTimeout(1200);

/** How many ideas in the studio start with this. */
async function ideas(mark: string): Promise<number> {
  const { entities } = (await (await fetch(`${URL_()}/api/sync?scope=studio`)).json()) as { entities: { kind: string; data: { idea?: string } }[] };
  return entities.filter(({ kind, data }) => kind === "project" && data.idea?.startsWith(mark)).length;
}

const FRIDGE = /^A man is talking to his fridge\.?$/;

test("right after the words are on the screen", async ({ playwright }) => {
  const page = await start(playwright);
  await talk(page, 1);
  await expect(box(page)).toHaveValue(FRIDGE);
  await die();
  const after = await start(playwright);
  await expect(box(after)).toHaveValue(FRIDGE);
  await calm(after);
  await expect(box(after)).toHaveValue(FRIDGE);
});

test("right after a finished talk", async ({ playwright }) => {
  const page = await start(playwright);
  await talk(page, 1);
  await hush(page);
  await expect(box(page)).toHaveValue(FRIDGE);
  await die();
  const after = await start(playwright);
  await expect(box(after)).toHaveValue(FRIDGE);
  await calm(after);
  await expect(box(after)).toHaveValue(FRIDGE);
});

for (const ms of [0, 40, 150, 400, 900]) {
  test(`${ms} ms into Return`, async ({ playwright }) => {
    const page = await start(playwright);
    const mark = `Take ${randomUUID().slice(0, 8)}.`;
    await box(page).pressSequentially(mark);
    await talk(page, 1);
    await page.keyboard.press("Enter");
    await page.waitForTimeout(ms);
    await die();
    const after = await start(playwright);
    const inBox = async () => ((await box(after).inputValue()).startsWith(mark) ? 1 : 0);
    // In the studio or still in the box: once, whole, and never both.
    await expect.poll(async () => (await ideas(mark)) + (await inBox())).toBe(1);
    await calm(after);
    expect((await ideas(mark)) + (await inBox())).toBe(1);
    if ((await inBox()) === 1) await expect(box(after)).toHaveValue(new RegExp(`^${mark} A man is talking to his fridge\\.?$`));
    else await expect(box(after)).toHaveValue("");
  });
}

test("after he typed on by hand", async ({ playwright }) => {
  const page = await start(playwright);
  await talk(page, 1);
  await hush(page);
  await expect(box(page)).toHaveValue(FRIDGE);
  await page.keyboard.press("End");
  await page.keyboard.type(" Then it snows, inside.", { delay: 30 });
  await page.waitForTimeout(50);
  await die();
  const after = await start(playwright);
  const all = /^A man is talking to his fridge\.? Then it snows, inside\.$/;
  await expect(box(after)).toHaveValue(all);
  await calm(after);
  await expect(box(after)).toHaveValue(all);
});

test("never, and the recording that is kept brings no word a second time", async ({ playwright }) => {
  const page = await start(playwright);
  const mark = `Take ${randomUUID().slice(0, 8)}.`;
  await box(page).pressSequentially(mark);
  await talk(page, 1);
  await hush(page);
  const all = new RegExp(`^${mark} A man is talking to his fridge\\.?$`);
  await expect(box(page)).toHaveValue(all);
  await running.pop()?.close();
  // Opened again, and killed, and opened again, all within the five minutes.
  const second = await start(playwright);
  await calm(second);
  await expect(box(second)).toHaveValue(all);
  await die();
  const third = await start(playwright);
  await calm(third);
  await expect(box(third)).toHaveValue(all);
  await box(third).press("Enter");
  await expect.poll(() => ideas(mark)).toBe(1);
  await die();
  const last = await start(playwright);
  await calm(last);
  await expect(box(last)).toHaveValue("");
  expect(await ideas(mark)).toBe(1);
});

/** Leaves no room in localStorage for a single letter. */
const fill = (page: Page) => page.evaluate(() => {
  for (let size = 1 << 22; size >= 1; size = Math.floor(size / 2)) {
    for (let more = true; more; ) {
      try {
        localStorage.setItem("filler", (localStorage.getItem("filler") ?? "") + "x".repeat(size));
      } catch {
        more = false;
      }
    }
  }
});

for (const how of ["killed", "closed"]) {
  test(`with a full localStorage, and then ${how}`, async ({ playwright }) => {
    const first = await start(playwright);
    // As on a device he has used: the count of writes is there and still fits, and nothing new does.
    await box(first).pressSequentially("No");
    await box(first).fill("");
    await first.waitForTimeout(100);
    await fill(first);
    await running.pop()?.close();
    const page = await start(playwright);
    await talk(page, 1);
    await hush(page);
    await expect(box(page)).toHaveValue(FRIDGE);
    if (how === "killed") await die();
    else await running.pop()?.close();
    for (let time = 0; time < 2; time++) {
      const after = await start(playwright);
      await expect(box(after)).toHaveValue(FRIDGE);
      await calm(after);
      await expect(box(after)).toHaveValue(FRIDGE);
      await running.pop()?.close();
    }
  });
}

test("with two windows, where he talked in one and typed in the other", async ({ playwright }) => {
  const one = await start(playwright);
  const two = await one.context().newPage();
  await open(two);
  await one.bringToFront();
  await talk(one, 1);
  await expect(box(one)).toHaveValue(FRIDGE);
  await two.bringToFront();
  await box(two).focus();
  await two.keyboard.type("Then it snows.", { delay: 30 });
  await two.waitForTimeout(50);
  await die();
  const after = await start(playwright);
  await expect(box(after)).toHaveValue("Then it snows.");
  await expect(after.locator(".idea-more")).toContainText("A man is talking to his fridge");
  await after.getByRole("button", { name: "Add it here" }).click();
  const all = /^Then it snows\.\nA man is talking to his fridge\.?$/;
  await expect(box(after)).toHaveValue(all);
  await calm(after);
  await expect(box(after)).toHaveValue(all);
  await expect(after.locator(".idea-more")).toHaveCount(0);
});
