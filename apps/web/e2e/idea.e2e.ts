import { expect, type Page, test } from "../src/test/browser";
import { base } from "./studio";

/** As a document has it: hard line ends, spaces that don't break and too many empty lines. */
const PASTED = ["A talk show host is done with one guest, and turns to the camera.", "", "", ...Array.from({ length: 14 }, (_, index) => [`Host: And then you post it, for the ${index + 1}. time?`, "Bruno: There is no feed.  ", ""]).flat(), "Cut to the slide."].join("\r\n");
const box = (page: Page) => page.getByRole("textbox", { name: "A new idea" });

async function paste(page: Page, text: string): Promise<void> {
  await box(page).evaluate((element, all) => {
    const data = new DataTransfer();
    data.setData("text/plain", all);
    element.dispatchEvent(new ClipboardEvent("paste", { clipboardData: data, bubbles: true, cancelable: true }));
  }, text);
}

/** Where he writes, against what lies under it. */
const lastLine = (page: Page) => page.evaluate(() => {
  const words = document.querySelector(".idea textarea")?.getBoundingClientRect();
  const foot = document.querySelector(".idea-foot")?.getBoundingClientRect();
  return Math.round((foot?.top ?? 0) - (words?.bottom ?? 0));
});

for (const [size, viewport] of Object.entries({ desktop: { width: 1360, height: 860 }, phone: { width: 390, height: 844 } })) {
  test(`an idea of a page and a half is at home on Home, ${size}`, async ({ page }) => {
    await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
    await page.setViewportSize(viewport);
    await page.goto(`${base()}/`);
    await box(page).focus();
    await page.keyboard.type("Okay. ");
    await paste(page, PASTED);
    const aside = page.getByRole("button", { name: /^Put it aside/ });
    await expect(aside).toBeVisible();
    await expect(box(page)).toBeFocused();
    const all = await box(page).inputValue();
    expect(all).toMatch(/^Okay\. A talk show host .+camera\.\n\nHost: And then .+\nBruno: There is no feed\.\n\nHost:/);
    expect(all).not.toMatch(/\r| |\n{3}| \n/);
    // He goes on at the end of it, sees that, and takes back only that.
    await expect.poll(() => lastLine(page)).toBeGreaterThanOrEqual(0);
    // Also when what lies under his words grows later on.
    await page.locator(".idea-foot").evaluate((element) => element.style.setProperty("padding-top", "90px"));
    await expect.poll(() => lastLine(page)).toBeGreaterThanOrEqual(0);
    await page.locator(".idea-foot").evaluate((element) => element.style.removeProperty("padding-top"));
    await page.keyboard.press("Enter");
    await page.keyboard.type("Over.");
    await expect(box(page)).toHaveValue(`${all}\nOver.`);
    await expect.poll(() => lastLine(page)).toBeGreaterThanOrEqual(0);
    await page.keyboard.press("ControlOrMeta+z");
    await page.keyboard.press("ControlOrMeta+z");
    await expect(box(page)).toHaveValue(all);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);

    await page.reload();
    await expect(box(page)).toHaveValue(all);
    await expect(aside).toBeVisible();
    await aside.click();
    await expect(aside).toHaveCount(0);
    // The first lines are enough to know it by, and Home is back under them.
    const height = await box(page).evaluate((element) => element.parentElement?.getBoundingClientRect().height ?? 0);
    expect(height).toBeLessThan(130);
    await box(page).click({ position: { x: 20, y: 12 } });
    await expect(aside).toBeVisible();
    await expect(box(page)).toBeFocused();
    await page.getByRole("button", { name: "Keep for later" }).click();
    await expect(box(page)).toHaveValue("");
    await expect(aside).toHaveCount(0);
  });
}

test("a film's idea waits as he left it, and changing it later asks whether the writers should write again", async ({ page }) => {
  await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(`${base()}/`);
  await box(page).focus();
  await page.keyboard.type(`Take ${Math.random().toString(36).slice(2, 8)}. `);
  await paste(page, PASTED);
  const all = await box(page).inputValue();
  await page.getByRole("button", { name: "Keep for later" }).click();
  await expect(box(page)).toHaveValue("");
  // On Home it moves while other tests make films, so it is opened by its address.
  const film = async () => {
    const { entities } = (await (await fetch(`${base()}/api/sync?scope=studio`)).json()) as { entities: { id: string; data: { idea?: string } }[] };
    return entities.find(({ data }) => data.idea === all)?.id;
  };
  await expect.poll(film).toBeDefined();
  await page.goto(`${base()}/p/${await film()}/write`);
  await expect(page).toHaveURL(/\/script\?view=idea$/);
  const idea = page.getByRole("textbox", { name: "The idea" });
  await expect(idea).toHaveValue(all);
  await idea.focus();
  await page.keyboard.press("ControlOrMeta+End");
  await page.keyboard.press("ControlOrMeta+ArrowDown");
  await page.keyboard.type(" The end.");
  await expect(idea).toHaveValue(/ The end\.$/);
  await page.reload();
  await expect(idea).toHaveValue(/ The end\.$/);
  await page.getByRole("button", { name: /^Start the writers/ }).click();
  // He stays where the script will be.
  await expect(page).toHaveURL(/\/script(\?|$)/);
  await expect(page).not.toHaveURL(/view=/);
  const address = page.url().replace(/\/script.*$/, "/script?view=idea");
  // As many as are set, which another test may be changing.
  await expect(page.locator(".hold-seat").first()).toBeVisible();
  await page.goto(address);
  const question = page.getByRole("group", { name: "The idea has changed" });
  await expect(idea).toBeVisible();
  await expect(question).toHaveCount(0);
  await idea.focus();
  await page.keyboard.type("Really. ");
  await page.waitForTimeout(300);
  // Not while he writes.
  await expect(question).toHaveCount(0);
  await idea.blur();
  await expect(question).toBeVisible();
  await page.getByRole("button", { name: "Leave it" }).click();
  await expect(question).toHaveCount(0);
  await page.reload();
  await expect(idea).toBeVisible();
  await expect(question).toHaveCount(0);
});
