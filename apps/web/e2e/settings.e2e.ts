import { expect, type Page, test } from "../src/test/browser";
import { base } from "./studio";
import { takeTurns } from "./turn";

// Who writes is the same for the whole studio, so nobody may start writers meanwhile.
takeTurns();

/** The other tests have the same studio. */
const asNew = async () => {
  const answer = await fetch(`${base()}/api/settings`, { method: "PATCH", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body: JSON.stringify({ writers: null, drawingsAtOnce: null }) });
  expect(answer.ok).toBe(true);
};
test.beforeEach(asNew);
test.afterEach(asNew);

test("a choice counts in every open window at once, and is there after a reload", async ({ page, context, browserName }) => {
  test.skip(browserName !== "chromium", "The studio has one set of settings, and both browsers share a studio.");
  await context.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(`${base()}/`);
  await page.getByRole("button", { name: "Settings, theme and keys" }).click();
  await page.getByRole("menuitem", { name: "Settings" }).click();
  await expect(page).toHaveURL(/\/settings$/);
  const other = await context.newPage();
  await other.goto(`${base()}/settings`);
  const two = (each: Page) => each.getByRole("radio", { name: "Two at a time" });
  await expect(two(other)).not.toBeChecked();

  await page.getByRole("checkbox", { name: "Gemini" }).click();
  await two(page).click();
  await expect(two(other)).toBeChecked();
  await expect(other.getByRole("checkbox", { name: "Gemini" })).not.toBeChecked();
  await other.reload();
  await expect(two(other)).toBeChecked();
  await expect(other.getByRole("checkbox", { name: "Gemini" })).not.toBeChecked();
});
