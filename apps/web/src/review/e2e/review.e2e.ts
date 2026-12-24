import { expect, type Locator, spliceyIsOn, test } from "../../test/browser";
import { ScriptedCrew } from "./crew";
import { API, change, composer, Film, isPlaying, rows } from "./room";

let film: Film;
let crew: ScriptedCrew | undefined;
/** Words that only this run of a test uses. */
let mark = "";

test.beforeEach(async ({ browserName }, { title, retry }) => {
  film = await Film.find();
  mark = `${browserName}${title.length}${retry}`;
});
test.afterEach(async () => {
  await crew?.stop();
  crew = undefined;
  // Each test starts with nothing unfinished from the one before.
  const left = (await film.all("note")).filter(({ data }) => data.state === "draft" || data.state === "queued");
  if (left.length > 0) await change("Clear up", left.map(({ id, rev }) => ({ op: "delete", id, baseRev: rev })));
});

test("eight notes from a phone are sent as one batch, and each is seen to done", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 390, height: 844 }, hasTouch: true });
  const page = await context.newPage();
  const texts = Array.from({ length: 8 }, (_, index) => `${mark} note ${index + 1}`);
  await film.open(page, "?f=120");
  for (const [index, text] of texts.entries()) {
    await composer(page).tap();
    await page.keyboard.type(text);
    await page.keyboard.press("Enter");
    await expect(rows(page, "draft")).toHaveCount(index + 1);
    // It plays on from two seconds before, and he lets it run a little.
    await expect(isPlaying(page)).toBeVisible();
    await page.waitForTimeout(400);
  }
  expect((await film.notes(new RegExp(mark))).every(({ data }) => data.state === "draft")).toBe(true);

  crew = new ScriptedCrew(API, 250);
  await page.getByRole("button", { name: "Send 8 notes" }).tap();
  await expect(rows(page, "working").first()).toBeVisible();
  const done = rows(page, "done").filter({ hasText: mark });
  await expect(done).toHaveCount(8, { timeout: 20_000 });
  expect(crew.jobs).toHaveLength(1);

  const pins = page.locator(`.alm-strip-pin[data-done][data-tip^="${mark}"]`);
  await expect(pins).toHaveCount(8);
  for (const text of texts) {
    const row = done.filter({ hasText: text });
    await expect(row).toContainText("Take a look");
    await row.locator(".note-body").tap();
    await expect(row).not.toContainText("Take a look");
    await page.waitForTimeout(1000);
  }
  // The last one is still open. Leaving the page clears it too.
  await film.open(page);
  await expect(done).toHaveCount(0);
  await expect(pins).toHaveCount(0);
  await context.close();
});

test("N stops the film and gives him the caret within a tenth of a second", async ({ page }) => {
  await film.open(page, "?f=240");
  await page.evaluate(() => {
    const times: number[] = [];
    Object.assign(window, { times });
    const watch = (event: KeyboardEvent) => {
      if (event.key !== "n") return;
      const started = performance.now();
      const look = () => {
        if (document.activeElement?.closest(".composer")) requestAnimationFrame(() => setTimeout(() => times.push(performance.now() - started)));
        else setTimeout(look);
      };
      look();
    };
    window.addEventListener("keydown", watch, { capture: true });
  });
  for (let round = 0; round < 5; round++) {
    await page.keyboard.press("Space");
    await expect(isPlaying(page)).toBeVisible();
    await page.waitForTimeout(500);
    await page.keyboard.press("n");
    await expect(composer(page)).toBeFocused();
    await expect(isPlaying(page)).toBeHidden();
    await page.waitForTimeout(100);
    await page.keyboard.press("Escape");
  }
  const times = await page.evaluate(() => Reflect.get(window, "times") as number[]);
  console.log(`N to a painted caret: ${times.map((time) => `${time.toFixed(0)} ms`).join(", ")}`);
  expect(times).toHaveLength(5);
  expect(Math.max(...times)).toBeLessThan(100);
});

test("everything works from the keyboard, and the first letter counts", async ({ page }) => {
  await film.open(page, "?f=400");
  await page.keyboard.type(`Make him blink ${mark}`, { delay: 40 });
  await expect(composer(page)).toHaveValue(`Make him blink ${mark}`);
  await page.keyboard.press("Enter");
  await expect(isPlaying(page)).toBeVisible();
  await page.keyboard.press("Space");
  // All in one go, and N is a key too.
  await page.keyboard.type(`not funny ${mark}`, { delay: 40 });
  await expect(composer(page)).toHaveValue(`not funny ${mark}`);
  // K stops and L goes on, for hands that know them.
  await page.keyboard.press("Enter");
  await page.keyboard.press("k");
  await page.keyboard.press("l");
  await expect(isPlaying(page)).toBeVisible();
  await expect(composer(page)).toHaveValue("");
  await page.keyboard.press("k");

  const verdict = page.getByRole("radiogroup", { name: /^Verdict/ });
  await page.keyboard.press("2");
  await expect(verdict.getByRole("radio", { name: "Revise" })).toBeChecked();
  await page.keyboard.press("1");
  await expect(verdict.getByRole("radio", { name: "Approved" })).toBeChecked();
  await expect(page.locator(".verdict-slate")).toBeVisible();

  crew = new ScriptedCrew(API, 300);
  await page.keyboard.press("ControlOrMeta+Enter");
  await expect(page.locator(".status-line")).toContainText("back to Revise");
  await expect(rows(page, "done").filter({ hasText: mark })).toHaveCount(2, { timeout: 15_000 });
  await page.keyboard.press("]");
  await expect(page.locator(".note[aria-current]")).toHaveCount(1);
});

test("a finished note plays before and after, and goes back to work with a reply", async ({ page }) => {
  crew = new ScriptedCrew(API, 200);
  await film.open(page, "?f=1500");
  await page.keyboard.press("n");
  await page.keyboard.type(`More air ${mark}`);
  await page.keyboard.press("ControlOrMeta+Enter");
  const row = page.locator(".note").filter({ hasText: mark });
  await expect(row).toHaveAttribute("data-stage", "done", { timeout: 15_000 });
  await row.locator(".note-body").click();
  const length = () => page.locator(".alm-stage-time .timecode").last().innerText();
  const after = await length();
  await row.getByRole("button", { name: "Before" }).click();
  await expect(isPlaying(page)).toBeVisible();
  await expect.poll(length).not.toBe(after);
  await page.keyboard.press("b");
  await expect.poll(length).toBe(after);
  await row.getByRole("textbox").fill("Still too tight");
  await page.keyboard.press("Enter");
  await expect(row).toHaveAttribute("data-stage", /waiting|working/);
  await expect(row).toHaveAttribute("data-stage", "done", { timeout: 15_000 });
  await expect(row).toContainText("Still too tight");
});

test("a guest's reaction lands on the right frame with their name", async ({ browser }) => {
  const context = await browser.newContext({ viewport: { width: 1194, height: 834 }, hasTouch: true });
  const page = await context.newPage();
  const { id, name } = await film.addCut();
  await film.open(page, `?cut=${id}&f=600`);
  await page.getByRole("button", { name: "House lights" }).tap();
  const room = page.locator(".screening");
  await page.waitForTimeout(1500);
  await room.locator(".screening-room").tap();
  await room.getByLabel("Your first name").fill("Percy");
  await room.getByLabel("In your own words").fill(mark);
  await room.getByRole("button", { name: "Lost me" }).tap();
  await expect(room.locator(".screening-ask")).toBeHidden();
  await page.keyboard.press("Escape");

  await expect.poll(() => film.notes(new RegExp(mark))).toHaveLength(1);
  const [note] = await film.notes(new RegExp(mark));
  expect(note?.data).toMatchObject({ body: `Lost me. ${mark}`, source: "guest", seat: "Percy", state: "draft", target: { cutId: id } });
  const start = note?.data.target.start ?? 0;
  expect(start).toBeGreaterThan(600);
  expect(start).toBeLessThan(720);
  const row = rows(page, "guest").filter({ hasText: mark });
  await expect(row).toContainText("Percy, a guest");
  await row.locator(".note-body").tap();
  await expect(page).toHaveURL(new RegExp(`f=${start}`));
  await expect(page.locator(".cutmenu").first()).toContainText(name);
  await context.close();
});

test("words survive a crash halfway through, and notes written offline arrive later", async ({ browser }) => {
  const context = await browser.newContext();
  const page = await context.newPage();
  await film.open(page, "?f=300");
  await page.keyboard.press("n");
  await page.keyboard.type(`Half a thought ${mark}`);
  // No unload, no blur: the page is simply gone.
  await page.close({ runBeforeUnload: false });

  const again = await context.newPage();
  await film.open(again);
  await expect(composer(again)).toHaveValue(`Half a thought ${mark}`);
  await context.setOffline(true);
  await again.keyboard.press("n");
  await again.keyboard.type(", finished");
  await again.keyboard.press("ControlOrMeta+Enter");
  await expect(rows(again, "waiting").filter({ hasText: mark })).toBeVisible();
  expect(await film.notes(new RegExp(mark))).toHaveLength(0);
  await again.waitForTimeout(300);
  await again.close();

  crew = new ScriptedCrew(API, 200);
  await context.setOffline(false);
  const later = await context.newPage();
  await film.open(later);
  await expect(rows(later, "done").filter({ hasText: `${mark}, finished` })).toBeVisible({ timeout: 20_000 });
  await context.close();
});

test("the panel says what it will do, and each finding takes one key", async ({ page }) => {
  crew = new ScriptedCrew(API, 300);
  const { id, name } = await film.addCut();
  await film.open(page, `?cut=${id}&f=0`);
  await expect(page.locator(".panel")).toContainText("About 6 minutes");
  await page.getByRole("button", { name: `Show ${name} to the panel` }).click();
  await expect(page.getByRole("progressbar", { name: "The panel is watching" })).toBeVisible();
  await expect(rows(page, "finding")).toHaveCount(3, { timeout: 15_000 });
  await rows(page, "finding").first().locator(".note-body").click();
  await expect(page).toHaveURL(/f=96/);
  await page.keyboard.press("Enter");
  await expect(rows(page, "accepted")).toHaveCount(1);
  await page.keyboard.press("Backspace");
  await expect(rows(page, "finding")).toHaveCount(1);
  await page.getByRole("button", { name: "It’s on purpose" }).click();
  await expect.poll(async () => (await film.notes(/other hand/)).at(-1)?.data).toMatchObject({ state: "superseded", dismissedWhy: "It’s on purpose" });
});

test("approving a cut asks about the sound once, locks it and rolls the premiere", async ({ page }) => {
  const { id, name } = await film.addCut();
  await film.open(page, `?cut=${id}&f=200`);
  const approve = page.getByRole("button", { name: `Approve ${name}` });
  for (const width of [900, 390, 1200]) {
    await page.setViewportSize({ width, height: 800 });
    await expect.poll(() => spliceyIsOn(approve)).toBe(false);
  }
  await approve.click();
  await page.getByRole("button", { name: "It sounds right" }).click();
  await expect(page.locator(".premiere")).toBeVisible();
  await page.waitForTimeout(400);
  await page.keyboard.press("Space");
  await expect(page.locator(".premiere")).toBeHidden();
  await expect(page.locator(".finish-done")).toContainText("approved and locked");
  expect((await film.all("cut")).find((cut) => cut.id === id)?.data.status).toBe("approved");
});

test("two cuts play side by side, and a key jumps between the scenes that differ", async ({ page }) => {
  const cuts = await film.all("cut");
  const nine = cuts.find(({ data }) => data.name === "Cut 09");
  await film.open(page, `?cut=${nine?.id}&f=0`);
  await page.getByRole("button", { name: "Compare two cuts" }).click();
  await expect(page.locator(".alm-compare")).toBeVisible();
  await expect(page.locator(".changes li")).toHaveCount(2);
  await page.keyboard.press("]");
  await expect(page).toHaveURL(/f=1287/);
  await page.keyboard.press("]");
  const second = page.url();
  await page.getByText("Side by side").click();
  await page.getByRole("button", { name: "Compare two cuts" }).click();
  await expect(page.locator(".alm-stage")).toBeVisible();
  // The frame is still the one he was on.
  await expect.poll(() => new URL(page.url()).searchParams.get("cut")).toBe(new URL(second).searchParams.get("cut"));
});

test("a note begun while comparing on a phone can be written, and the way back is there after", async ({ browser }) => {
  const [newest] = (await film.all("cut")).filter(({ data }) => data.sections.length > 0).sort((a, b) => b.data.number - a.data.number);
  const context = await browser.newContext({ viewport: { width: 390, height: 664 }, hasTouch: true });
  const page = await context.newPage();
  await film.open(page, `?cut=${newest?.id}&f=0`);
  await page.getByRole("button", { name: "Compare two cuts" }).tap();
  await expect(page.locator(".alm-compare")).toBeVisible();
  await expect(composer(page)).toBeHidden();

  await page.keyboard.press("n");
  await expect(composer(page)).toBeFocused();
  // The top bar goes when the keyboard comes, and the keyboard leaves about this much.
  const [field, body] = [await page.locator(".review .composer").boundingBox(), await page.locator(".project-body").boundingBox()];
  expect((field?.y ?? 0) + (field?.height ?? 0) - (body?.y ?? 0)).toBeLessThan(384);
  await page.keyboard.type(`${mark} while comparing`);
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await film.notes(new RegExp(mark))).length).toBe(1);

  await page.getByRole("button", { name: "Compare two cuts" }).tap();
  await expect(page.locator(".alm-compare")).toBeHidden();
  await context.close();
});

test("on an iPad he points at a part of the picture and says what is wrong with it", async ({ browser, browserName }) => {
  const context = await browser.newContext({ viewport: { width: 834, height: 1194 }, hasTouch: true });
  const page = await context.newPage();
  await film.open(page, "?f=700");
  await page.locator(".pointer").tap();
  await expect(isPlaying(page)).toBeVisible();
  const box = await page.locator(".pointer").boundingBox();
  if (!box) throw new Error("There is no picture.");
  const at = (x: number, y: number) => ({ x: box.x + box.width * x, y: box.y + box.height * y });
  if (browserName === "chromium") {
    const touch = await context.newCDPSession(page);
    await touch.send("Input.dispatchTouchEvent", { type: "touchStart", touchPoints: [at(0.2, 0.25)] });
    await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [at(0.4, 0.5)] });
    await touch.send("Input.dispatchTouchEvent", { type: "touchMove", touchPoints: [at(0.6, 0.75)] });
    await touch.send("Input.dispatchTouchEvent", { type: "touchEnd", touchPoints: [] });
  } else {
    // Playwright can't drag a finger in WebKit, so this one is a mouse.
    await page.mouse.move(at(0.2, 0.25).x, at(0.2, 0.25).y);
    await page.mouse.down();
    await page.mouse.move(at(0.6, 0.75).x, at(0.6, 0.75).y, { steps: 5 });
    await page.mouse.up();
  }
  await expect(composer(page)).toBeFocused();
  await expect(isPlaying(page)).toBeHidden();
  await page.keyboard.type(`His hair ${mark}`);
  await page.keyboard.press("Enter");
  await expect.poll(async () => (await film.notes(new RegExp(mark)))[0]?.data.target.region?.x).toBeCloseTo(0.2, 1);
  await expect(isPlaying(page)).toBeVisible();
  await context.close();
});

test("Cmd+Z in a field takes back his typing there, then the studio's last change", async ({ page }) => {
  crew = new ScriptedCrew(API, 200);
  await film.open(page, "?f=1500");
  await page.keyboard.press("n");
  await page.keyboard.type(`More air ${mark}`);
  await page.keyboard.press("ControlOrMeta+Enter");
  const row = rows(page, "done").filter({ hasText: mark });
  await expect(row).toBeVisible({ timeout: 15_000 });

  /** Something in the studio to undo, and then a field that must not reach it too soon. */
  const verdict = page.getByRole("radiogroup", { name: /^Verdict/ });
  const undoesHereFirst = async (field: Locator) => {
    const before = await verdict.getByRole("radio", { checked: true }).getAttribute("value");
    await page.keyboard.press(before === "revise" ? "3" : "2");
    const after = before === "revise" ? "open" : "revise";
    const status = () => verdict.getByRole("radio", { checked: true }).getAttribute("value");
    await expect.poll(status).toBe(after);
    await field.click();
    await page.keyboard.type("Too soon");
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.press("Backspace");
    await page.keyboard.press("ControlOrMeta+z");
    await page.waitForTimeout(100);
    expect(await status(), "the studio is left alone while there are words to take back").toBe(after);
    for (let press = 0; press < 6 && (await field.inputValue()) !== ""; press++) {
      await page.keyboard.press("ControlOrMeta+z");
      await page.waitForTimeout(50);
    }
    expect(await status(), "taking back the last word is not yet the studio's turn").toBe(after);
    await page.keyboard.press("ControlOrMeta+z");
    await expect.poll(status, "with nothing left here, it is the studio's turn").toBe(before);
    await expect(field).toHaveValue("");
    await expect(field).toBeFocused();
    await page.keyboard.press("Escape");
  };
  await row.locator(".note-body").click();
  await undoesHereFirst(row.getByRole("textbox"));
  await undoesHereFirst(composer(page));

  // In a screening there are two fields side by side, and a guest never reaches the studio.
  await page.keyboard.press("2");
  await page.keyboard.press("3");
  await expect(verdict.getByRole("radio", { name: "Open" })).toBeChecked();
  await page.getByRole("button", { name: "House lights" }).click();
  await page.waitForTimeout(800);
  await page.keyboard.press("Space");
  const [words, guest] = [page.getByLabel("In your own words"), page.getByLabel("Your first name")];
  await words.click();
  await page.keyboard.type("So good");
  await guest.click();
  await page.keyboard.type("Percy");
  await words.click();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(words).toHaveValue("");
  await expect(guest).toHaveValue("Percy");
  await page.keyboard.press("ControlOrMeta+z");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(guest).toHaveValue("Percy");
  await expect.poll(() => page.evaluate(() => document.fullscreenElement !== null)).toBe(true);
  // Leaving full screen is leaving the screening. Escape does the first, and it is one press in all.
  await page.evaluate(() => document.exitFullscreen());
  await expect(page.locator(".screening")).toBeHidden();
  await expect(verdict.getByRole("radio", { name: "Open" })).toBeChecked();
});

test("Edit, Undo in the menu takes back his typing step by step, then the studio's last change", async ({ page }) => {
  await film.open(page, "?f=1500");
  const verdict = page.getByRole("radiogroup", { name: /^Verdict/ });
  await page.keyboard.press("2");
  await page.keyboard.press("3");
  await expect(verdict.getByRole("radio", { name: "Open" })).toBeChecked();
  const field = composer(page);
  await field.click();
  await page.keyboard.type("One");
  await page.waitForTimeout(1100);
  await page.keyboard.type(" two");
  // A menu makes the browser undo without ALM hearing a key, so this keeps the key from ALM.
  await page.evaluate(() => window.addEventListener("keydown", (event) => event.key === "z" && event.stopImmediatePropagation(), { capture: true }));
  const choose = () => page.keyboard.press("ControlOrMeta+z");
  await choose();
  await expect(field).toHaveValue("One");
  await choose();
  await expect(field).toHaveValue("");
  await expect(verdict.getByRole("radio", { name: "Open" })).toBeChecked();
  await choose();
  await expect(verdict.getByRole("radio", { name: "Revise" })).toBeChecked();
});
