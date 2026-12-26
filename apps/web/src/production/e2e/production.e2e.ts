import { expect, type Locator, spliceyIsOn, test } from "../../test/browser";
import { Film } from "./film";

test("shoots everything in two steps, and the takes land in the film", async ({ page }) => {
  const film = await Film.open(page);
  await page.getByRole("button", { name: "Shoot all 2 scenes" }).click();
  const dialog = page.getByRole("dialog", { name: "Shoot 3 shots" });
  await expect(dialog.getByRole("button", { name: "Cancel" })).toBeFocused();
  await expect(dialog).toContainText("what those cost too much is the most you can lose past it");
  await expect(dialog).toContainText("You haven’t watched this version of the film.");
  await film.approve();

  await expect(page.locator(".alm-strip-bands > span")).toHaveCount(3);
  await expect(page.locator(".gossip").first()).not.toBeEmpty();
  await expect(page.locator(".alm-strip-bands > span")).toHaveCount(0, { timeout: 60_000 });
  expect(await film.bought()).toEqual(["succeeded", "succeeded", "succeeded"]);
  // Every shot has its take, so ALM has put them together.
  await expect(page.locator(".price-bar")).toHaveText(/^Your first cut is ready/, { timeout: 60_000 });

  // The film plays them at once, and still does after a reload.
  await page.reload();
  await page.keyboard.press("Space");
  await expect(page.locator(".stage video").first()).toBeAttached();
});

test("chooses with one key, says why not with another, and sees before and after", async ({ page }) => {
  const film = await Film.open(page);
  await film.suggest();
  const shot = film.row(0);
  await shot.locator(".shot-open").click();
  await page.getByRole("button", { name: "Shoot this one" }).click();
  await page.waitForFunction(() => /Approve \d/.test(document.querySelector("dialog[open]")?.textContent ?? ""));
  await page.getByLabel("Leave room for a second take of each").check();
  await film.approve();
  const takes = shot.locator(".take-tile");
  await expect(takes).toHaveCount(1);

  // The second one fits what he approved, so nothing asks him again.
  await page.getByRole("button", { name: "Another take" }).click();
  await expect(takes).toHaveCount(2);
  await expect(page.locator("dialog[open]")).toHaveCount(0);

  // ALM looks at both and says which one is better. He sees them side by side when he wants to.
  await expect(shot).toContainText("Her look lands.");
  await expect(shot.locator(".take-tile[data-in-film]")).toContainText("1");
  await page.keyboard.press("t");
  await expect(page.locator(".alm-grid figure")).toHaveCount(2);
  await page.keyboard.press("1");
  await expect(shot.locator(".take-tile[data-in-film]")).toContainText("1");
  await page.keyboard.press("Escape");
  await expect(page.locator(".alm-grid")).toHaveCount(0);
  await expect.poll(async () => (await film.all("shot")).some(({ data }) => data.pickedTakeId)).toBe(true);

  await page.keyboard.press("b");
  await expect(page.locator(".alm-compare")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".alm-compare")).toHaveCount(0);

  await page.keyboard.press("x");
  await page.keyboard.type("The lid floats");
  await page.keyboard.press("Enter");
  await expect(shot.locator(".prompt")).toContainText("Avoid this: The lid floats.");
  await expect(shot.locator(".take-tile[data-in-film]")).toContainText("2");
});

test("says what happened when it goes wrong, and only he settles what nobody knows", async ({ page }) => {
  const film = await Film.open(page);
  await film.suggest();
  const shot = film.row(1);
  await shot.locator(".shot-open").click();
  const prompt = shot.getByRole("textbox", { name: /^Prompt for/ });
  await prompt.fill("Gail lifts the lid [refuse]");
  await page.getByRole("button", { name: "Shoot this one" }).click();
  await film.approve();
  await expect(shot).toContainText("Blocked by Higgsfield safety filter (0 credits charged).");
  await expect(shot.getByRole("button", { name: /^Re-quote on / })).toBeVisible();
  await shot.getByRole("button", { name: "Change the prompt" }).click();
  await expect(prompt).toBeFocused();

  // The refusal cost nothing. His yes was to the words that were turned down, so other words need another one.
  await prompt.fill("Gail lifts the lid [lost]");
  await page.getByRole("button", { name: "Shoot this one" }).click();
  await film.approve();
  await expect(shot).toContainText("stay set aside until you say");
  // Until he says, no key and no button may pay for it again.
  await prompt.blur();
  await page.keyboard.press("Shift+T");
  await expect(page.locator(".price-bar")).toContainText("Nobody knows yet whether the last take of 1B was charged.");
  await expect(page.getByRole("dialog")).toHaveCount(0);
  await expect(page.locator(".price-bar").getByRole("button", { name: "Shoot" })).toHaveCount(0);
  expect((await film.bought()).sort()).toEqual(["failed", "unknown"]);
  await shot.getByRole("button", { name: "It never charged" }).click();
  await expect(shot).toContainText("The provider never charged for this one.");
  // It is still chosen, and now it has a price again.
  await expect(page.locator(".price-bar")).toContainText(/\d credits/);
  expect((await film.bought()).sort()).toEqual(["failed", "failed"]);
});

test("a long line stays inside the panel, with everything he can press", async ({ page }) => {
  const film = await Film.open(page, { line: "Is that my pot, or is it the one your sister left here in the spring and never asked about again?" });
  await film.suggest();
  const shot = film.row(0);
  await shot.locator(".shot-open").click();
  await expect(shot.getByRole("button", { name: "Record" })).toBeVisible();
  const right = (one: Locator) => one.evaluateAll((all) => Math.max(...all.map((each) => each.getBoundingClientRect().right)));
  expect(await right(shot.locator(".shot-more :is(p, button, textarea)"))).toBeLessThanOrEqual(await right(shot));
});

test("records a line in a real voice", async ({ page }) => {
  const film = await Film.open(page);
  await film.suggest();
  const shot = film.row(0);
  await shot.locator(".shot-open").click();
  await shot.getByRole("button", { name: "Record" }).click();
  await page.getByRole("searchbox", { name: "Find a voice" }).fill("Sloane");
  await page.getByRole("radio", { name: "Sloane" }).click();
  await expect(page.getByRole("dialog", { name: "Record 1 line" })).toBeVisible();
  await film.approve();
  await expect(shot.getByRole("button", { name: "Hear it" })).toBeVisible();
  const [line] = (await film.all("beat")).filter(({ data }) => data.speaker === "Karen");
  expect(line?.data.voiceAssetId).toBeTruthy();
});

test("goes from the last Ready to a first cut with one press", async ({ page }) => {
  const film = await Film.open(page);
  await film.suggest();
  await film.ready();
  const opening = page.getByRole("region", { name: "The shoot" });
  await expect(opening.getByRole("heading")).toHaveText("3 shots, two takes for the one that matters most");
  await expect(opening).toContainText("You have 1,250");
  await opening.getByRole("button", { name: "Shoot the film" }).click();
  await expect(page.locator(".price-bar")).toContainText("ALM goes on by itself");

  // He isn't there. The studio does the rest.
  await page.goto("about:blank");
  await expect.poll(async () => (await film.all("cut")).length, { timeout: 120_000 }).toBe(1);
  expect(await film.bought()).toEqual(["succeeded", "succeeded", "succeeded", "succeeded"]);
  await page.goBack();
  await expect(page.getByRole("region", { name: "Shots that need you" })).toContainText("One shot didn’t come out right");
  await expect(page.getByRole("region", { name: "Shots that need you" })).toContainText("Gail has two right hands.");

  // The better take is in the film, and his own pick goes before it, in a Ready scene too.
  const shot = film.row(0);
  await shot.locator(".shot-open").click();
  await expect(shot).toContainText("Her look lands.");
  await expect(shot.locator(".take-tile[data-in-film]")).toContainText("1");
  await page.keyboard.press("2");
  await expect(shot.locator(".take-tile[data-in-film]")).toContainText("2");

  await page.getByRole("button", { name: "Watch it" }).click();
  await expect(page).toHaveURL(/\/edit\?.*view=review/);
  // It plays by itself.
  await expect(page.getByRole("button", { name: "Pause", exact: true })).toBeVisible();
  await expect(page.locator("video").first()).toBeAttached();
  await expect(page).toHaveURL(/[?&]cut=/);
});

test("has one clip made again from Edit, and an approved cut goes on in a new one", async ({ page }) => {
  const film = await Film.open(page);
  await page.getByRole("button", { name: "Shoot all 2 scenes" }).click();
  await film.approve();
  await expect.poll(async () => (await film.all("cut")).length, { timeout: 120_000 }).toBe(1);
  const [first] = await film.all("cut");
  if (!first) throw new Error("There is no cut.");
  await film.patch(first.id, { status: "approved" });
  const approved = (await film.all("cut")).find(({ id }) => id === first.id);

  await page.goto(page.url().replace(/\/produce.*/, `/edit?cut=${first.id}`));
  await page.getByRole("button", { name: "Regenerate clip" }).click();
  const dialog = page.getByRole("dialog", { name: "Regenerate clip" });
  await expect(dialog.getByRole("region", { name: "Exactly what is sent" })).toContainText("Start frame kitchen.png");
  expect(await film.bought()).toHaveLength(3);
  await film.approve();
  await expect(page.locator(".clip-news .gossip")).not.toBeEmpty();
  await expect(page.getByRole("button", { name: "Regenerate clip" })).toHaveCount(0);
  // It is here by itself, and changes nothing until he takes it.
  await page.getByRole("list", { name: "Takes of this shot" }).getByRole("button", { name: "Take 2" }).click();
  expect(await film.bought()).toEqual(["succeeded", "succeeded", "succeeded", "succeeded"]);
  await expect.poll(async () => (await film.all("cut")).length).toBe(2);
  const cuts = await film.all("cut");
  expect(cuts.find(({ id }) => id === first.id)).toEqual(approved);
  const next = cuts.find(({ id }) => id !== first.id);
  const second = (await film.all("take")).find(({ data }) => data.number === 2);
  expect(next?.data).toMatchObject({ status: "draft", parentId: first.id });
  expect(next?.data.sections[0]).toMatchObject({ assetId: second?.data.assetId });
  await expect(page).toHaveURL(new RegExp(`cut=${next?.id}`));
});

test.describe("on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true });

  test("the button that costs something is free of Splicey", async ({ page, browserName }) => {
    // The edge that an iPhone keeps for itself.
    const phone = browserName === "chromium" ? await page.context().newCDPSession(page) : undefined;
    await phone?.send("Emulation.setSafeAreaInsetsOverride", { insets: { bottom: 34, bottomMax: 34 } });
    await Film.open(page);
    const shoot = page.getByRole("button", { name: "Shoot all 2 scenes" });
    await expect(shoot).toBeVisible();
    await expect.poll(() => spliceyIsOn(shoot)).toBe(false);
  });
});
