import { expect, type Page, test } from "../src/test/browser";
import { base } from "./studio";
import { takeTurns } from "./turn";

// Who writes is the same for the whole studio, so nobody may start writers meanwhile.
takeTurns();

/** The other tests have the same studio. */
const asNew = async () => {
  const answer = await fetch(`${base()}/api/settings`, { method: "PATCH", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body: JSON.stringify({ writers: null, drawingsAtOnce: null, talkKey: null, updateChannel: null }) });
  expect(answer.ok).toBe(true);
};
test.beforeEach(asNew);
test.afterEach(asNew);

const picker = async (page: Page, word: string, title: string) => {
  await page.locator(`.film-words [data-word="${word}"]`).first().click();
  const dialog = page.getByRole("dialog", { name: title });
  await expect(dialog).toBeVisible();
  return dialog;
};

test("a choice counts in every open window at once, is there after a reload, and undo sends the one before", async ({ page, context, browserName }) => {
  test.skip(browserName !== "chromium", "The studio has one set of settings, and both browsers share a studio.");
  await context.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(`${base()}/`);
  await page.getByRole("button", { name: "Settings, theme and keys" }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  await expect(page.getByRole("heading", { name: "Film setup" })).toBeVisible();

  const other = await context.newPage();
  await other.goto(`${base()}/settings/app`);
  await other.getByRole("button", { name: /^Updates/ }).click();
  const nightly = (each: Page) => each.getByRole("radio", { name: "Nightly" });
  await expect(nightly(other)).not.toBeChecked();

  const images = await picker(page, "images", "Images");
  await images.getByRole("radio", { name: "Two at a time" }).click();
  await page.keyboard.press("Escape");
  await expect(images).toBeHidden();
  await page.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: /^App/ }).click();
  await expect(page).toHaveURL(/\/settings\/app$/);
  await page.getByRole("button", { name: /^Updates/ }).click();
  await nightly(page).click();
  await expect(nightly(other)).toBeChecked();

  // A reload of the other window has both, from the studio.
  await other.reload();
  await other.getByRole("button", { name: /^Updates/ }).click();
  await expect(nightly(other)).toBeChecked();
  await other.getByRole("navigation", { name: "Settings" }).getByRole("button", { name: /^Film setup/ }).click();
  await expect(other).toHaveURL(/\/settings$/);
  const there = await picker(other, "images", "Images");
  await expect(there.getByRole("radio", { name: "Two at a time" })).toBeChecked();
  await other.keyboard.press("Escape");

  // Cmd+Z, with no field in use, sends the channel from before. Back goes to the part of Settings before.
  await page.locator("body").click({ position: { x: 5, y: 5 } });
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.getByRole("status").filter({ hasText: "Taken back: Updates: Nightly." })).toBeVisible();
  await expect(nightly(page)).not.toBeChecked();
  await other.reload();
  await expect(other.locator(".film-words")).toBeVisible();
  await other.goto(`${base()}/settings/app`);
  await other.getByRole("button", { name: /^Updates/ }).click();
  await expect(nightly(other)).not.toBeChecked();
  await page.goBack();
  await expect(page.getByRole("heading", { name: "Film setup" })).toBeVisible();
});

test("search finds a setting by plain words, and says so when nothing is there", async ({ page, context }) => {
  await context.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(`${base()}/settings`);
  await expect(page.getByRole("heading", { name: "Film setup" })).toBeVisible();
  await page.keyboard.press("/");
  await expect(page.getByRole("searchbox", { name: "Search settings" })).toBeFocused();
  await page.keyboard.type("nightly");
  await expect(page.getByRole("heading", { name: "Search results" })).toBeVisible();
  await expect(page.getByRole("radio", { name: "Nightly" })).toBeVisible();
  await page.keyboard.press("Escape");
  await page.keyboard.type("zebra");
  await expect(page.getByText("Nothing found for “zebra”.")).toBeVisible();
});
