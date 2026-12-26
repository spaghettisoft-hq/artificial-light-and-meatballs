import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch } from "../../../e2e/studio";
import { DEVICES, tooSmall } from "../../../e2e/thumb";
import { expect, type Page, test } from "../../test/browser";
import { base, card, DRAWN_MS, entities, type Film, giveWays, left, lit, newFilm, openCards, small, statuses } from "./film";

/** He writes in place of talking. What he says goes the same way. */
async function say(page: Page, words: string): Promise<void> {
  await page.keyboard.press("n");
  await page.keyboard.type(words);
  await page.keyboard.press("Enter");
  await expect(card(page).locator("li", { hasText: words })).toBeVisible();
  await page.keyboard.press("Escape");
}
const isScene = (page: Page, number: number) => expect(card(page).getByRole("heading", { level: 2 })).toHaveText(`${number}Scene ${number}`);

/** Around something on the picture, with a mouse or a finger. `turns` says how far he gets. */
async function circle(page: Page, { isFinger = false, turns = 1 } = {}): Promise<void> {
  await card(page).locator(".ink").evaluate((ink, [pointerType, far]) => {
    const { left: x, top: y, width, height } = ink.getBoundingClientRect();
    const send = (type: string, t: number) => ink.dispatchEvent(new PointerEvent(type, { bubbles: true, cancelable: true, isPrimary: true, pointerId: 1, pointerType: String(pointerType), button: type === "pointermove" ? -1 : 0, clientX: x + width * (0.5 + 0.12 * Math.cos(t * 2 * Math.PI)), clientY: y + height * (0.5 + 0.22 * Math.sin(t * 2 * Math.PI)) }));
    // There is no real finger to hold on to.
    ink.setPointerCapture = () => undefined;
    send("pointerdown", 0);
    for (let step = 1; step <= 24 * Number(far); step += 1) send("pointermove", step / 24);
    if (far === 1) send("pointerup", 1);
  }, [isFinger ? "touch" : "mouse", turns] as const);
}

/** A finger on the words of the card. */
async function swipe(page: Page, x: number, y: number): Promise<void> {
  await card(page).getByRole("heading", { level: 2 }).evaluate((from, [dx, dy]) => {
    const stage = from.closest<HTMLElement>(".cards-stage");
    if (!stage) throw new Error("There is no card.");
    stage.setPointerCapture = () => undefined;
    const box = from.getBoundingClientRect();
    const send = (type: string, part: number) => from.dispatchEvent(new PointerEvent(type, { bubbles: true, isPrimary: true, pointerId: 7, pointerType: "touch", clientX: box.x + 20 + dx * part, clientY: box.y + 10 + dy * part }));
    send("pointerdown", 0);
    for (let step = 1; step <= 6; step += 1) send("pointermove", step / 6);
    send("pointerup", 1);
  }, [x, y] as const);
}

test("six scenes from the first card to all ready, with the keyboard alone", async ({ page }) => {
  const film = await newFilm();
  await openCards(page, film);
  await expect(left(page)).toHaveText("6 left");
  await isScene(page, 1);
  await page.keyboard.press("Enter");

  await isScene(page, 2);
  await circle(page);
  // He drew, and nobody knows yet what about.
  await expect(lit(page)).toHaveCount(0);
  await say(page, "It has to be a phone.");
  await expect(card(page).locator("ins").first()).toBeVisible();
  await expect(lit(page)).toContainText("Make it again");
  await page.keyboard.press("Enter");
  await isScene(page, 3);
  await expect(small(page, 2)).toHaveAttribute("data-state", "making");

  // Only words changed, so there is nothing to make again. He sees the new line where the old one was.
  await say(page, "Make it shorter.");
  await expect(card(page).getByRole("button", { name: /says: Shorter\. Over\./ })).toBeVisible();
  await expect(lit(page)).toContainText("Ready");
  await page.keyboard.press("Enter");

  await isScene(page, 4);
  await page.keyboard.press("l");
  await isScene(page, 5);
  // Scene 2 is back by now, and he is still where he was.
  await expect(small(page, 2)).toHaveAttribute("data-state", "waiting", { timeout: DRAWN_MS + 8000 });
  await isScene(page, 5);
  await page.keyboard.press("r");
  await isScene(page, 6);
  await page.keyboard.press("ArrowLeft");
  await isScene(page, 5);
  await expect(card(page).getByText("Ready")).toBeVisible();
  await page.keyboard.press("Enter");
  await isScene(page, 6);
  await page.keyboard.press("Enter");

  // The one he put off was put off before the other one was made.
  await isScene(page, 4);
  await page.keyboard.press("Enter");
  await isScene(page, 2);
  await expect(card(page).getByText("Revision 2")).toBeVisible();
  await expect(card(page).getByText("You asked for")).toBeVisible();
  await expect(card(page).locator("[data-mark] path")).toHaveCount(0);
  await page.keyboard.down("b");
  await expect(card(page).locator("[data-mark] path").first()).toBeVisible();
  await page.keyboard.up("b");
  await expect(card(page).locator("[data-mark] path")).toHaveCount(0);
  await page.keyboard.press("Enter");

  await expect(page.getByRole("heading", { name: "All 6 scenes are ready" })).toBeVisible();
  await expect.poll(() => statuses(film)).toEqual(Array(6).fill("approved"));
  await page.keyboard.press("Enter");
  await expect(page).toHaveURL(/\/produce/);
});

test("he goes on before the answer is there, and a scene that wasn't clear comes back to him", async ({ page }) => {
  const film = await newFilm(3);
  await openCards(page, film);
  await say(page, "And that thing there, you know.");
  await page.keyboard.press("Enter");
  await isScene(page, 2);
  await expect(small(page, 1)).toHaveAttribute("data-state", "waiting");
  await isScene(page, 2);
  await say(page, "Yeah, that one is good.");
  await page.keyboard.press("Enter");
  await isScene(page, 1);
  await expect(small(page, 2)).toHaveAttribute("data-state", "ready");
  await expect(card(page).getByText("It’s back, because this wasn’t clear. What should change here?")).toBeVisible();
  await expect(card(page).getByText("And that thing there, you know.")).toBeVisible();
  await expect(lit(page)).toHaveCount(0);
  // Return has nothing to press, and R still means Ready.
  await page.keyboard.press("Enter");
  await isScene(page, 1);
  await page.keyboard.press("r");
  await isScene(page, 3);
  await expect(small(page, 1)).toHaveAttribute("data-state", "ready");
});

test("he takes back what he did last, on this card and on the one before", async ({ page }) => {
  const film = await newFilm(2);
  await openCards(page, film);
  const undo = () => page.keyboard.press(process.platform === "darwin" ? "Meta+z" : "Control+z");
  await say(page, "Make it shorter.");
  await expect(card(page).getByRole("button", { name: /says: Shorter/ })).toBeVisible();
  await undo();
  await expect(card(page).getByRole("textbox", { name: "Kroft says" })).toHaveValue("Forty-one was great. Over.");
  await expect(card(page).locator("li")).toHaveCount(0);
  await page.keyboard.press("Enter");
  await isScene(page, 2);
  await undo();
  await isScene(page, 1);
  await expect(small(page, 1)).toHaveAttribute("data-state", "waiting");
});

test("a word he writes himself is never written over", async ({ page }) => {
  const film = await newFilm(2);
  await openCards(page, film);
  const line = card(page).getByRole("textbox", { name: "Kroft says" });
  await say(page, "Make it shorter.");
  await expect(card(page).getByRole("button", { name: /says: Shorter/ })).toBeVisible();
  await card(page).getByRole("button", { name: /says: Shorter/ }).click();
  await expect(line).toBeFocused();
  await line.fill("Mine. Over.");
  await page.keyboard.press("Escape");
  await expect(page).toHaveURL(/view=cards/);
  await expect.poll(async () => (await entities(film)).flatMap((one) => (one.kind === "beat" ? [one.data.line] : []))).toContain("Mine. Over.");
});

test("a new voice reaches a scene he called Ready when he says so, and one undo takes all of it back", async ({ page }) => {
  const film = await newFilm(3);
  await openCards(page, film);
  const voiceIn = async (scene: string | undefined) => (await entities(film)).flatMap((one) => (one.kind === "beat" && one.data.sceneId === scene ? [one.data.voiceAssetId] : []))[0];
  // The scene has a voice before he says yes to it.
  await expect.poll(async () => (await entities(film)).some((one) => one.kind === "job" && one.data.type === "voice" && one.data.status === "succeeded")).toBe(true);
  await page.keyboard.press("Enter");
  await isScene(page, 2);
  await expect.poll(() => voiceIn(film.scenes[0])).toBeTruthy();
  const before = await voiceIn(film.scenes[0]);
  await say(page, "He sounds too young.");
  await expect(card(page).getByText("Kroft sounds like Lewis in 2 scenes. One you called Ready keeps the old voice.")).toBeVisible();
  await card(page).getByRole("button", { name: "Change it there too" }).click();
  await expect(card(page).getByText("Kroft sounds like Lewis in 2 scenes. The one you called Ready has it too.")).toBeVisible();
  await expect(small(page, 1)).toHaveAttribute("data-state", "ready");
  await expect.poll(() => voiceIn(film.scenes[0])).not.toBe(before);
  await expect.poll(async () => (await statuses(film))[0]).toBe("approved");
  await card(page).getByRole("button", { name: "Undo" }).click();
  await expect.poll(() => voiceIn(film.scenes[0])).toBe(before);
  await expect.poll(async () => (await statuses(film))[0]).toBe("approved");
  await expect(small(page, 1)).toHaveAttribute("data-state", "ready");
});

test("the film so far plays from any card, and Return is back on it", async ({ page }) => {
  await openCards(page, await newFilm(2));
  await page.keyboard.press("Enter");
  await isScene(page, 2);
  await page.getByRole("button", { name: "The film so far" }).click();
  await expect(card(page)).toHaveCount(0);
  await expect(page.getByRole("button", { name: "Pause the film" })).toBeVisible();
  await page.keyboard.press("Enter");
  await isScene(page, 2);
});

test("a second window says that the film is open in the first, and takes it over with everything he said", async ({ page, context }) => {
  const film = await newFilm(2);
  await openCards(page, film);
  await circle(page);
  await say(page, "It has to be a phone.");
  await expect(card(page).getByLabel("Understood").first()).toBeVisible();
  const other = await context.newPage();
  await other.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await other.goto(page.url());
  await expect(other.getByRole("heading", { name: "You have this project open in another window" })).toBeVisible();
  await expect(card(other)).toHaveCount(0);
  await other.keyboard.press("Enter");
  await isScene(other, 1);
  await expect(card(other).getByText("It has to be a phone.")).toBeVisible();
  await expect(page.getByRole("heading", { name: "You have this project open in another window" })).toBeVisible();
  await other.keyboard.press("Enter");
  await isScene(other, 2);
  await expect(small(other, 1)).toHaveAttribute("data-state", "making");
  const of = async (type: string) => (await entities(film)).filter((one) => one.kind === "job" && one.data.type === type && (type !== "crew" || String(one.data.input.prompt) !== ""));
  await expect.poll(async () => (await of("draw")).length).toBe(1);
  // It was answered in the first window, and isn't asked again.
  expect(await of("crew")).toHaveLength(1);
});

test.describe("on his phone", () => {
  test.use({ viewport: DEVICES.phone, hasTouch: true, isMobile: true });

  test("six scenes from the first card to all ready, with a thumb alone", async ({ page }) => {
    const film = await newFilm();
    await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
    await page.goto(`${process.env.ALM_E2E_URL}/p/${film.project}/rough-cut`);
    await page.getByRole("button", { name: "Go through them" }).tap();
    await isScene(page, 1);
    expect(await tooSmall(page)).toEqual([]);
    expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
    await swipe(page, 0, -140);
    await isScene(page, 2);
    await expect(small(page, 1)).toHaveAttribute("data-state", "ready");
    await swipe(page, 0, 140);
    await isScene(page, 1);
    await page.getByRole("button", { name: "Ready", exact: true }).tap();
    await isScene(page, 2);

    await circle(page, { isFinger: true });
    await expect(card(page).locator("[data-mark] path").first()).toBeVisible();
    await card(page).getByRole("textbox", { name: "What should change in this scene" }).tap();
    await page.keyboard.type("It has to be a phone.");
    await page.keyboard.press("Enter");
    await page.evaluate(() => document.activeElement instanceof HTMLElement && document.activeElement.blur());
    await expect(lit(page)).toContainText("Make it again");
    await page.getByRole("button", { name: "Make it again" }).tap();
    await isScene(page, 3);
    await swipe(page, -150, 0);
    await isScene(page, 4);
    // Too short to mean anything.
    await swipe(page, 0, -20);
    await isScene(page, 4);
    for (const number of [4, 5, 6]) {
      await isScene(page, number);
      await swipe(page, 0, -140);
    }
    await isScene(page, 3);
    await swipe(page, 0, -140);
    await expect(card(page).getByText("Revision 2")).toBeVisible({ timeout: DRAWN_MS + 8000 });
    await swipe(page, 0, -140);
    await expect(page.getByRole("heading", { name: "All 6 scenes are ready" })).toBeVisible();
    await expect.poll(() => statuses(film)).toEqual(Array(6).fill("approved"));
    await page.getByRole("link", { name: "Next: Produce" }).tap();
    await expect(page).toHaveURL(/\/produce/);
  });
});

test("nothing he said, drew or decided is gone after the browser is killed", async ({ playwright, browserName }) => {
  test.skip(browserName !== "chromium", "WebKit's processes cannot be told apart to kill them.");
  const profile = mkdtempSync(join(tmpdir(), "alm-cards-"));
  const film: Film = await newFilm(3);
  const start = async () => {
    const context = await launch(playwright[browserName], profile);
    return { context, page: await context.newPage() };
  };
  try {
    const { context, page } = await start();
    await openCards(page, film);
    await page.keyboard.press("Enter");
    await isScene(page, 2);
    await circle(page);
    await page.keyboard.press("n");
    await page.keyboard.type("It has to be a phone.");
    await page.keyboard.press("Enter");
    // Gone from this one before anybody has answered, and in the middle of a line on the next.
    await page.keyboard.press("Enter");
    await isScene(page, 3);
    await circle(page, { turns: 0.8 });
    await page.keyboard.press("n");
    await page.keyboard.type("Make it sho");
    await page.waitForTimeout(60);
    for (const pid of execFileSync("pgrep", ["-f", profile], { encoding: "utf8" }).trim().split("\n")) {
      try {
        process.kill(Number(pid), "SIGKILL");
      } catch {
        // It went down with its parent.
      }
    }
    await context.close().catch(() => undefined);

    const { context: again, page: after } = await start();
    await openCards(after, film);
    await expect(small(after, 1)).toHaveAttribute("data-state", "ready");
    await isScene(after, 3);
    await expect(card(after).locator("[data-mark]").filter({ has: after.locator("path") })).toHaveCount(1);
    await expect(card(after).getByRole("textbox", { name: "What should change in this scene" })).toHaveValue("Make it sho");
    // And the one he had left is made as he asked, mark and all.
    const notes = async () => (await entities(film)).flatMap((one) => (one.kind === "take" && one.data.recipe.params.note ? [one.data.recipe.params.note as { marks: unknown[]; sentences: { text: string }[] }] : []));
    await expect.poll(async () => (await notes()).map(({ marks, sentences }) => [marks.length, sentences.map(({ text }) => text).join()])).toEqual([[1, "It has to be a phone."]]);
    await again.close();
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

test("another way a scene could go comes up with one key, and one more scene follows it", async ({ page }) => {
  const film = await newFilm(3);
  await giveWays(film);
  await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  await page.goto(`${base()}/p/${film.project}/rough-cut`);
  // The mark on the wall opens that card.
  await page.getByRole("button", { name: "2 other ways this could go" }).click();
  await isScene(page, 1);
  const mark = card(page).locator(".card-ways > button");
  await expect(mark).toContainText("2 other ways");
  // With the mouse over it he sees them, and nothing changes.
  await mark.hover();
  await expect(card(page).locator(".card-ways li")).toHaveCount(2);
  await expect(card(page).locator(".card-ways li").first()).toContainText("Gemini’s way");
  await expect(card(page).locator(".card-ways li").last()).toHaveText("What you wroteThe microphone hums.");
  await page.mouse.move(5, 5);
  await expect(card(page).locator(".card-ways li")).toHaveCount(0);

  await page.keyboard.press("v");
  await expect(mark).toContainText("Gemini’s way");
  await expect(card(page).locator("ins", { hasText: "Out." })).toBeVisible();
  // The picture is still that of the other one.
  await expect(lit(page)).toContainText("Make it again");
  // A press does the same, and the next Return isn't one on the mark.
  await mark.click();
  await expect(mark).toContainText("What you wrote");
  await expect(mark).not.toBeFocused();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(card(page).locator(".card-script")).toContainText("Out.");
  await expect.poll(async () => (await entities(film)).filter((one) => one.kind === "beat" && one.data.sceneId === film.scenes[0]).length).toBe(2);

  await card(page).getByRole("button", { name: "Add it" }).click();
  await expect(card(page).getByRole("heading", { level: 2 })).toHaveText("2Left alone");
  await expect(lit(page)).toContainText("Draw it");
  await expect.poll(async () => (await entities(film)).filter((one) => one.kind === "scene").length).toBe(4);
});

test("he says yes to all that are done from the wall, and one undo takes it back", async ({ page }) => {
  // ALM draws them, so each shows what its words say. It starts two at once, and nobody here starts a third.
  const drawnFilm = async () => {
    const film = await newFilm(2, { isDrawn: false });
    await page.goto(`${base()}/p/${film.project}/rough-cut`);
    await page.getByRole("button", { name: "Draw all 2" }).click();
    await expect.poll(async () => (await entities(film)).filter((one) => one.kind === "take" && one.data.status === "ready").length, { timeout: DRAWN_MS + 8000 }).toBe(2);
    return film;
  };
  await page.addInitScript(() => sessionStorage.setItem("alm.launched", "1"));
  const film = await drawnFilm();
  // Going through them is still the way that is lit.
  await expect(page.locator(".cards-way")).toHaveClass(/button-primary/);
  await expect(page.locator(".all-good")).toHaveClass(/button-quiet/);
  await page.getByRole("button", { name: "Go through them" }).click();
  await say(page, "And that thing there.");
  await page.keyboard.press("Escape");
  await page.locator(".board-head").getByRole("button", { name: "They’re all good" }).click();
  await expect(page.getByText("1 is ready, 1 still to come.")).toBeVisible();
  await expect.poll(() => statuses(film)).toEqual(["open", "approved"]);
  await expect(page.locator(".board-head").getByRole("button", { name: "They’re all good" })).toHaveCount(0);
  await page.keyboard.press("ControlOrMeta+z");
  await expect.poll(() => statuses(film)).toEqual(["open", "open"]);

  // The same from the cards, and then shooting is what is lit.
  await drawnFilm();
  await page.getByRole("button", { name: "Go through them" }).click();
  await page.locator(".cards-row").getByRole("button", { name: "They’re all good" }).click();
  await expect(page.getByText("All 2 scenes are ready")).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(page.locator(".board-head").getByRole("link", { name: "Shoot it" })).toHaveClass(/button-primary/);
});

test("in the Mac app the way out stands beside the window's buttons, and the bar moves the window", async ({ page }) => {
  const film = await newFilm();
  await openCards(page, film);
  const out = page.locator(".cards-top button").first();
  const x = () => out.evaluate((button) => button.getBoundingClientRect().left);
  const drag = (at: string) => page.locator(at).first().evaluate((one) => getComputedStyle(one).getPropertyValue("--shell-drag").trim());
  const before = await x();
  // The app says so on the page. Its three buttons end 70 points from the edge, at any zoom.
  for (const [width, zoom] of [[1440, 1], [720, 2], [608, 1.25]] as const) {
    await page.setViewportSize({ width, height: 800 });
    await page.evaluate((scale) => {
      document.documentElement.dataset.shell = "mac";
      document.documentElement.style.setProperty("--shell-zoom", String(scale));
    }, zoom);
    expect((await x()) * zoom).toBeGreaterThanOrEqual(76);
    expect([await drag(".cards-top"), await drag(".cards-top h1"), await drag(".cards-top button")]).toEqual(["move", "move", "none"]);
  }
  // In full screen there are none, and it is where a browser has it.
  await page.setViewportSize({ width: 1200, height: 820 });
  await page.evaluate(() => document.documentElement.toggleAttribute("data-shell-full", true));
  expect(await x()).toBe(before);
});
