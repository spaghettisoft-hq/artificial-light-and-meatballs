import { DEVICES, tooSmall } from "../../../e2e/thumb";
import { expect, type Page, test } from "../../test/browser";
import { addMockup, base, bringKroft, card, DRAWN_MS, entities, type Film, lit, newFilm, people } from "./film";

const drawn = async (film: Film) => new Set((await entities(film)).flatMap((one) => (one.kind === "take" && one.data.status !== "failed" ? [one.data.shotId] : []))).size;
const kroftNow = async (id: string) => (await people()).find((one) => one.id === id)?.data;

async function openWall(page: Page, { project }: Film): Promise<void> {
  await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(`${base()}/p/${project}/rough-cut`);
}

test("he meets somebody new, has them changed, and their scenes are drawn once he says Go", async ({ page }) => {
  const film = await newFilm(2, { isDrawn: false });
  const { kroft } = await bringKroft(film);
  await openWall(page, film);
  await expect(page.getByText("I read the script and found one person who doesn’t exist yet.")).toBeVisible();
  await expect(page.getByRole("button", { name: /^Waits for Kroft/ })).toHaveCount(2);
  await page.locator(".new-people").getByRole("button", { name: "Meet them" }).click();
  await expect(card(page).getByRole("heading", { level: 2 })).toHaveText("Kroft");
  await expect(card(page).getByText("2 scenes wait for them")).toBeVisible();

  await page.keyboard.press("2");
  await expect(card(page).locator("[data-up] > b")).toHaveText("2");
  await page.keyboard.press("n");
  await page.keyboard.type("It has to be a phone.");
  await page.keyboard.press("Enter");
  await page.keyboard.press("Escape");
  await expect(lit(page)).toContainText("Make it again");
  await page.keyboard.press("Enter");
  // It is the only card, so he sees that it is on its way, and it opens again by itself.
  await expect(card(page).locator("[data-up] > b")).toHaveText("4", { timeout: DRAWN_MS + 8000 });
  await expect(card(page).getByText("You asked for")).toBeVisible();
  expect(await drawn(film)).toBe(0);

  await expect(lit(page)).toContainText("Go");
  await page.keyboard.press("Enter");
  // The last one, so he is back on the wall and sees what he started.
  await expect(page.locator(".board")).toBeVisible();
  await expect.poll(async () => (await kroftNow(kroft))?.stage).toBe("approved");
  expect((await kroftNow(kroft))?.description).toBe("With glasses.");
  await expect.poll(() => drawn(film), { timeout: 2 * DRAWN_MS + 8000 }).toBe(2);
});

test("he goes with everybody from the wall, once the sketches are there", async ({ page }) => {
  const film = await newFilm(2, { isDrawn: false });
  const { kroft } = await bringKroft(film, 0);
  await openWall(page, film);
  await expect(page.getByText("I’m sketching them now.")).toBeVisible();
  await expect(page.locator(".new-people").getByRole("button", { name: "Meet them" })).toHaveCount(0);
  await addMockup(base(), kroft, {});
  await expect(page.getByText("Here is what they might look like.")).toBeVisible();
  await page.locator(".new-people").getByRole("button", { name: "Go", exact: true }).click();
  await expect(page.locator(".new-people")).toHaveCount(0);
  await expect(page.getByText("Drawing", { exact: true }).first()).toBeVisible();
  await expect.poll(async () => (await kroftNow(kroft))?.stage).toBe("approved");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.locator(".new-people")).toBeVisible();
  await expect.poll(async () => (await kroftNow(kroft))?.stage).toBe("mockup");
});

test("somebody he has plays the part, and one undo brings the new one back", async ({ page }) => {
  const film = await newFilm(2, { isDrawn: false });
  const { kroft, hollis } = await bringKroft(film);
  await openWall(page, film);
  // From the scene that waits.
  await page.getByRole("button", { name: /^Waits for Kroft/ }).first().click();
  await expect(card(page)).toBeVisible();
  await page.keyboard.press("s");
  await page.getByRole("searchbox", { name: "Find somebody" }).fill(film.project.slice(0, 4));
  await page.keyboard.press("Enter");
  const speakers = async () => [...new Set((await entities(film)).flatMap((one) => (one.kind === "beat" ? [one.data.characterId] : [])))];
  await expect.poll(speakers).toEqual([hollis]);
  await expect.poll(() => kroftNow(kroft)).toBeUndefined();
  // Nobody else is new, so he is back on the wall.
  await expect(page.locator(".board")).toBeVisible();
  await expect(page.locator(".new-people")).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect(page.locator(".new-people")).toBeVisible();
  await expect.poll(async () => (await kroftNow(kroft))?.stage).toBe("mockup");
});

test.describe("on his phone", () => {
  test.use({ viewport: DEVICES.phone, hasTouch: true, isMobile: true });

  test("an extra goes through with a thumb", async ({ page }) => {
    const film = await newFilm(2, { isDrawn: false });
    const { kroft } = await bringKroft(film);
    await openWall(page, film);
    await page.locator(".new-people").getByRole("button", { name: "Meet them" }).tap();
    await expect(card(page)).toBeVisible();
    expect(await tooSmall(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await page.getByRole("button", { name: "Version 3" }).tap();
    await expect(card(page).locator("[data-up] > b")).toHaveText("3");
    await page.getByRole("button", { name: "Just an extra" }).tap();
    await expect.poll(async () => (await kroftNow(kroft))?.stage).toBe("extra");
    await expect.poll(() => drawn(film), { timeout: 2 * DRAWN_MS + 8000 }).toBe(2);
  });
});
