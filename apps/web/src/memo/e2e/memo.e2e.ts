import { randomUUID } from "node:crypto";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { launch } from "../../../e2e/studio";
import { expect, type Page, test } from "../../test/browser";
import { box, kill, open, pretend, URL_ } from "./talk";

const PICTURES = join(import.meta.dirname, "../../../../../.run/memo");
const WORDS = [/idea for the Whistle-Stop\./, /talking to his fridge\./, /over and out\.$/];

/** A film with these scenes, for their cards on the storyboard. */
async function newFilm(scenes = ["Kitchen"]): Promise<string> {
  const film = randomUUID();
  for (const each of [
    { kind: "project", id: film, projectId: null, data: { type: "commercial", title: "The fridge", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false } },
    ...scenes.map((title, index) => ({ kind: "scene", id: randomUUID(), projectId: film, data: { order: `a${index}`, title, status: "open", action: "A fridge.", sound: "" } })),
  ]) {
    const body = JSON.stringify({ id: randomUUID(), label: "Seed", ops: [{ op: "create", ...each }] });
    expect((await fetch(`${URL_()}/api/changes`, { method: "POST", headers: { "Content-Type": "application/json", "X-ALM": "1" }, body })).ok).toBe(true);
  }
  return film;
}

test("a note on a scene is said, and goes by itself once its last words are here", async ({ context, page }) => {
  await pretend(context);
  const film = await newFilm();
  await page.goto(`${URL_()}/p/${film}/rough-cut`);
  const line = page.getByRole("textbox", { name: "What should change in Kitchen" });
  await line.click();
  // The caret is in the line, so the key talks to it.
  await page.keyboard.down("Alt");
  await expect(line).toHaveAttribute("placeholder", "I’m listening.");
  await page.evaluate(() => window.speak(1));
  await page.keyboard.up("Alt");
  await page.keyboard.press("Enter");
  await expect(line).not.toBeFocused();
  const notes = async () => {
    const { entities } = await (await fetch(`${URL_()}/api/sync?scope=project&project=${film}`)).json() as { entities: { kind: string; data: { type: string; input: { prompt?: string } } }[] };
    return entities.flatMap(({ kind, data }) => (kind === "job" && data.type === "crew" ? [data.input.prompt] : []));
  };
  await expect.poll(notes).toEqual([expect.stringMatching(/talking to his fridge\./)]);
  await expect(line).toHaveValue("");
});

/** Nothing fades or moves any more. */
const settled = (page: Page) => page.waitForFunction(() => document.getAnimations().every((each) => each.playState !== "running" || each.effect?.getTiming().iterations === Number.POSITIVE_INFINITY));

for (const [size, use] of Object.entries({ desktop: {}, phone: { viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true } })) {
  test.describe(size, () => {
    test.use(use);

    test("words come while he talks, and sending takes one step", async ({ context, page, browserName }, info) => {
      await pretend(context);
      const photo = (name: string) => page.screenshot({ path: join(PICTURES, `${size}-${browserName}-${name}.png`) });
      const talk = page.getByRole("button", { name: "Talk", exact: true });
      await open(page);
      await photo("1-empty");
      await (size === "phone" ? talk.tap() : talk.click());
      await expect(box(page)).toHaveAttribute("placeholder", "I’m listening.");
      await photo("2-listening");
      const took: number[] = [];
      for (const [index, words] of WORDS.entries()) {
        const said = page.evaluate((each) => window.speak(each), index);
        if (index === 0) {
          // A ring that anybody can see: at least a tenth wider on every side.
          await page.waitForFunction(() => {
            const mic = document.querySelector(".talk-button");
            return mic && new DOMMatrix(getComputedStyle(mic, "::before").transform).a > 1.25;
          });
          await photo("3-talking");
        }
        await said;
        const from = Date.now();
        await expect(box(page)).toHaveValue(words);
        took.push(Date.now() - from);
      }
      info.annotations.push({ type: "words after", description: took.join(", ") });
      console.log(`${size} ${browserName}: words ${took.join(", ")} ms after the end of a phrase`);
      await photo("4-words");
      expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth)).toBe(true);
      if (size === "phone") {
        await page.getByRole("button", { name: "Stop listening" }).tap();
        await expect(talk).toBeVisible();
        await settled(page);
        await photo("5-stopped");
        await page.getByRole("button", { name: "Capture" }).tap();
      } else {
        // It is more than a line by now, where Return makes a new one.
        await page.keyboard.press("ControlOrMeta+Enter");
      }
      await expect(box(page)).toHaveValue("");
      await expect.poll(() => page.evaluate(() => window.isOpen())).toBe(false);
      await expect(page.getByRole("link", { name: /idea for the Whistle-Stop, Idea/ }).first()).toBeVisible();
    });
  });
}

test("a pasted script stays in its lines, small enough to read", async ({ context, page, browserName }) => {
  await pretend(context);
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  const script = Array.from({ length: 6 }, (_, index) => (index % 2 === 0 ? "MARLOW: I told the printer we were on a deadline." : "TILDA: It took the day off.")).join("\n");
  await box(page).fill(script);
  await expect(box(page)).toHaveValue(script);
  expect((await box(page).boundingBox())?.height).toBeLessThan(330);
  await settled(page);
  await page.screenshot({ path: join(PICTURES, `phone-${browserName}-7-script.png`) });
});

test("he can finish a long talk on a phone without scrolling", async ({ context, page, browserName }) => {
  await pretend(context);
  await page.setViewportSize({ width: 390, height: 844 });
  await open(page);
  // Two minutes, about as fast as people talk.
  await box(page).fill(Array.from({ length: 26 }, () => "And the fridge says, over and out, and the man looks at it.").join(" "));
  await settled(page);
  await page.screenshot({ path: join(PICTURES, `phone-${browserName}-8-long.png`) });
  const [send, rooms] = await Promise.all([page.getByRole("button", { name: "Start the writers" }), page.locator(".rail")].map((each) => each.boundingBox()));
  expect(send && send.y + send.height).toBeLessThan(rooms?.y ?? 0);
  // He goes on, and sees it. The button to stop is there too.
  await page.getByRole("button", { name: "Talk", exact: true }).click();
  await page.evaluate(() => window.speak(1));
  await expect(box(page)).toHaveValue(/talking to his fridge\.$/);
  await page.screenshot({ path: join(PICTURES, `phone-${browserName}-9-going-on.png`) });
  const [text, over] = await Promise.all([box(page).boundingBox(), page.locator(".idea-foot").boundingBox()]);
  expect((text?.y ?? 0) + (text?.height ?? 0)).toBeLessThanOrEqual((over?.y ?? 0) + 4);
  await expect(page.getByRole("button", { name: "Stop listening" })).toBeInViewport({ ratio: 1 });
  await page.getByRole("button", { name: "Stop listening" }).click();
  await page.getByRole("button", { name: "Keep for later" }).click();
  await expect(box(page)).toHaveValue("");
});

test.describe("a page of words, told on a phone", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });

  test("shows the newest ones, though the caret isn't in it", async ({ context, page }) => {
    await pretend(context);
    await open(page);
    await box(page).fill(Array.from({ length: 26 }, () => "And the fridge says, over and out, and the man looks at it.").join(" "));
    await box(page).blur();
    await page.getByRole("button", { name: "Talk", exact: true }).tap();
    const under = () => page.evaluate(() => (document.querySelector(".idea textarea")?.getBoundingClientRect().bottom ?? 0) - (document.querySelector(".idea-foot")?.getBoundingClientRect().top ?? 0));
    for (let count = 1; count <= 5; count++) {
      await page.evaluate(() => window.speak(1));
      await expect(box(page)).toHaveValue(new RegExp(`(talking to his fridge\\.?\\s*){${count}}$|(A man is talking to his fridge\\.?\\s*){${count}}$`));
      expect(await under()).toBeLessThanOrEqual(0);
    }
    await expect(box(page)).not.toBeFocused();
  });
});

test("a film's idea is told in several phrases, each of them once, and the last one lands though he has left", async ({ context, page }) => {
  await pretend(context);
  const film = await newFilm();
  await page.goto(`${URL_()}/p/${film}/script?view=idea`);
  const idea = page.getByRole("textbox", { name: "The idea" });
  await expect(idea).toBeVisible();
  await page.getByRole("button", { name: "Talk", exact: true }).click();
  await page.waitForFunction(() => window.isOpen());
  for (const index of [0, 1]) await page.evaluate((each) => window.speak(each), index);
  await expect(idea).toHaveValue(/^I have an idea for .+\.\s+A man is talking to his fridge\.?$/i);
  await page.evaluate(() => window.speak(2));
  await page.getByRole("link", { name: "Rough Cut", exact: true }).click();
  const told = async () => {
    const { entities } = await (await fetch(`${URL_()}/api/sync?scope=studio`)).json() as { entities: { id: string; data: { idea?: string } }[] };
    return entities.find(({ id }) => id === film)?.data.idea ?? "";
  };
  const all = /^I have an idea for .+\.\s+A man is talking to his fridge\.?\s+And the fridge says,? over and out\.?$/i;
  await expect.poll(told).toMatch(all);
  await page.goto(`${URL_()}/p/${film}/script?view=idea`);
  await expect(idea).toHaveValue(all);
});

test("he holds a key, and lets go in the middle of nothing", async ({ context, page }) => {
  await pretend(context);
  await open(page);
  // The first thing he does on the page. No press came before it.
  await page.keyboard.down("Alt");
  await expect(page.getByRole("button", { name: "Stop listening" })).toBeVisible();
  await page.waitForFunction(() => window.isOpen());
  await page.evaluate(() => window.speak(1));
  await page.keyboard.up("Alt");
  await expect.poll(() => page.evaluate(() => window.isOpen())).toBe(false);
  await expect(box(page)).toHaveValue(/talking to his fridge\.?$/);
});

test("he plays a film and then talks", async ({ context, page }) => {
  await pretend(context);
  const [project, scene] = [randomUUID(), randomUUID()];
  const data = { type: "commercial", title: "The fridge", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false };
  const beat = { sceneId: scene, order: "a0", line: "Over and out.", action: "", advance: { type: "frames", frames: 240 }, gapFrames: 0, alternates: [] };
  const ops = [
    { op: "create", kind: "project", id: project, projectId: null, data },
    { op: "create", kind: "scene", id: scene, projectId: project, data: { order: "a0", title: "Kitchen", status: "open", action: "", sound: "" } },
    { op: "create", kind: "beat", id: randomUUID(), projectId: project, data: beat },
  ];
  const made = await page.request.post(`${URL_()}/api/changes`, { headers: { "X-ALM": "1" }, data: { id: randomUUID(), label: "A film", ops } });
  expect(made.ok()).toBe(true);
  await page.goto(`${URL_()}/p/${project}/rough-cut`);
  await expect(page.locator(".alm-strip canvas")).toBeVisible();
  await page.keyboard.press("Space");
  await page.waitForFunction(() => window.sessionType() === "playback");
  await page.keyboard.press("Space");
  // By a link, so it is the same page.
  await page.locator('.rail a[href="/"]').click();
  await page.getByRole("button", { name: "Talk", exact: true }).click();
  await expect(box(page)).toHaveAttribute("placeholder", "I’m listening.");
  await page.evaluate(() => window.speak(1));
  await expect(box(page)).toHaveValue(/talking to his fridge\.?$/);
  await page.getByRole("button", { name: "Stop listening" }).click();
  // The next film has its sound again, also with the mute switch on.
  await expect.poll(() => page.evaluate(() => window.sessionType())).toBe("playback");
});

test("says so when it may not listen", async ({ context, page, browserName }) => {
  await pretend(context);
  await context.addInitScript(() => {
    navigator.mediaDevices.getUserMedia = () => Promise.reject(new DOMException("No.", "NotAllowedError"));
  });
  await open(page);
  await page.getByRole("button", { name: "Talk", exact: true }).click();
  await expect(page.getByRole("status").filter({ hasText: "keeps ALM from the microphone" })).toBeVisible();
  await page.screenshot({ path: join(PICTURES, `desktop-${browserName}-6-refused.png`) });
});

test("everything he said is there after the browser is killed in the middle of a sentence", async ({ playwright, browserName }) => {
  test.skip(browserName !== "chromium", "WebKit's processes cannot be told apart to kill them.");
  const profile = mkdtempSync(join(tmpdir(), `alm-memo-${randomUUID()}`));
  try {
    const context = await launch(playwright[browserName], profile);
    await pretend(context);
    const page = await context.newPage();
    await open(page);
    await page.getByRole("button", { name: "Talk", exact: true }).click();
    await expect(box(page)).toHaveAttribute("placeholder", "I’m listening.");
    await page.evaluate(() => window.speak(0));
    await expect(box(page)).toHaveValue(WORDS[0]!);
    await page.evaluate(() => window.speak(1));
    // He takes no breath, so no pause has told anybody that there is a phrase.
    kill(profile);
    await context.close().catch(() => undefined);

    // He stops, all of it is on the screen, and then the browser is killed.
    const again = await launch(playwright[browserName], profile);
    await pretend(again);
    const after = await again.newPage();
    await open(after);
    await expect(box(after)).toHaveValue(/^I have an idea for the Whistle-Stop\. A man is talking to his fridge\.?$/);
    await after.getByRole("button", { name: "Talk", exact: true }).click();
    await expect(after.getByRole("button", { name: "Stop listening" })).toBeVisible();
    await after.waitForFunction(() => window.isOpen());
    await after.evaluate(() => window.speak(2));
    await after.getByRole("button", { name: "Stop listening" }).click();
    await expect(box(after)).toHaveValue(/over and out\.?$/);
    kill(profile);
    await again.close().catch(() => undefined);

    const last = await launch(playwright[browserName], profile);
    const end = await last.newPage();
    await open(end);
    await expect(box(end)).toHaveValue(/^I have an idea for the Whistle-Stop\. A man is talking to his fridge\.? And the fridge says,? over and out\.?$/);
    await last.close();
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});

/** He comes to this window. The test browser has no front, so it is told. */
async function comeTo(page: Page): Promise<void> {
  await page.bringToFront();
  await page.evaluate(() => void window.dispatchEvent(new Event("focus")));
}

test("two windows keep what is written in each, and he goes on in either", async ({ context, page, browserName }) => {
  await pretend(context);
  await open(page);
  const other = await context.newPage();
  await open(other);
  await page.bringToFront();
  await page.getByRole("button", { name: "Talk", exact: true }).click();
  await page.waitForFunction(() => window.isOpen());
  await page.evaluate(() => window.speak(1));
  await expect(box(page)).toHaveValue(/A man is talking to his fridge\.?/);
  // He may say more, so the other window has nothing to send yet.
  await comeTo(other);
  await other.waitForTimeout(300);
  await expect(box(other)).toHaveValue("");
  await expect(other.locator(".idea-more")).toHaveCount(0);
  await box(other).click();
  await other.keyboard.type("Then it snows.");
  await page.getByRole("button", { name: "Stop listening" }).click();
  // It is there once the last of it is written down.
  await expect(async () => {
    await comeTo(other);
    await expect(other.locator(".idea-more")).toContainText("A man is talking to his fridge", { timeout: 300 });
  }).toPass({ timeout: 20_000 });
  await expect(box(other)).toHaveValue("Then it snows.");
  await other.screenshot({ path: join(PICTURES, `two-windows-${browserName}.png`) });
  await other.setViewportSize({ width: 390, height: 844 });
  await other.screenshot({ path: join(PICTURES, `two-windows-phone-${browserName}.png`) });
  await other.getByRole("button", { name: "Add it here" }).click();
  await expect(box(other)).toHaveValue(/^Then it snows\.\nA man is talking to his fridge\.?$/);
  await expect(other.locator(".idea-more")).toHaveCount(0);
  await comeTo(page);
  await expect(box(page)).toHaveValue(/^Then it snows\.\nA man is talking/);
  await box(page).press("ControlOrMeta+Enter");
  await expect(box(page)).toHaveValue("");
  await comeTo(other);
  await expect(box(other)).toHaveValue("");
});

/** Twice, as quickly as a hand does it. */
async function tapTwice(page: Page): Promise<void> {
  for (let time = 0; time < 2; time++) {
    await page.keyboard.down("Alt");
    await page.waitForTimeout(40);
    await page.keyboard.up("Alt");
    await page.waitForTimeout(80);
  }
}
const isOpen = (page: Page) => page.evaluate(() => window.isOpen());

test("it stays on from one card to the next, shows when its card is out of sight, and one key ends it", async ({ context, page, browserName }) => {
  await pretend(context);
  const film = await newFilm(["Kitchen", "Street", "Roof", "Shop", "Beach", "Cellar", "Attic", "Garden", "Garage"]);
  await page.goto(`${URL_()}/p/${film}/rough-cut`);
  const line = (name: string) => page.getByRole("textbox", { name: `What should change in ${name}` });
  await line("Kitchen").click();
  await tapTwice(page);
  await expect(page.locator(".talk-button[data-stays]")).toHaveCount(1);
  await page.waitForFunction(() => window.isOpen());
  await page.mouse.move(5, 5);
  await page.screenshot({ path: join(PICTURES, `stays-card-${browserName}.png`) });
  const first = page.evaluate(() => window.speak(1));
  await first;
  await line("Street").click();
  expect(await isOpen(page)).toBe(true);
  await page.evaluate(() => window.speak(2));
  await expect(line("Kitchen")).toHaveValue(/talking to his fridge\./);
  await expect(line("Street")).toHaveValue(/over and out/i);
  await expect(page.locator(".talk-away")).toHaveCount(0);
  await line("Garage").evaluate((element) => element.scrollIntoView({ block: "end" }));
  await expect(page.locator(".talk-away")).toBeInViewport({ ratio: 1 });
  await page.screenshot({ path: join(PICTURES, `stays-away-${browserName}.png`) });
  await page.keyboard.press("Alt");
  await expect.poll(() => isOpen(page)).toBe(false);
  await expect(page.locator(".talk-away")).toHaveCount(0);
  // And it never comes along to another page.
  await line("Kitchen").click();
  await tapTwice(page);
  await page.waitForFunction(() => window.isOpen());
  await page.locator('.rail a[href="/"]').click();
  await expect(box(page)).toBeVisible();
  await expect.poll(() => isOpen(page)).toBe(false);
});

test("Escape ends the listening first, and only then closes the sheet", async ({ context, page, browserName }) => {
  await pretend(context);
  const film = await newFilm();
  await page.goto(`${URL_()}/p/${film}/rough-cut`);
  await expect(page.getByRole("textbox", { name: "What should change in Kitchen" })).toBeVisible();
  await page.keyboard.press("c");
  await expect(box(page)).toBeFocused();
  await tapTwice(page);
  await page.waitForFunction(() => window.isOpen());
  await settled(page);
  await page.screenshot({ path: join(PICTURES, `stays-idea-${browserName}.png`) });
  await page.keyboard.press("Escape");
  await expect.poll(() => isOpen(page)).toBe(false);
  await expect(box(page)).toBeVisible();
  await page.keyboard.press("Escape");
  await expect(box(page)).toHaveCount(0);
});

test.describe("by thumb", () => {
  test.use({ viewport: { width: 390, height: 844 }, hasTouch: true, isMobile: true });
  test("he holds the button to talk, or presses it and it stays on", async ({ context, page, browserName }) => {
    await pretend(context);
    await open(page);
    const button = page.locator(".talk-button");
    const thumb = { pointerType: "touch", pointerId: 7, button: 0, isPrimary: true, bubbles: true };
    await button.dispatchEvent("pointerdown", thumb);
    await page.waitForFunction(() => window.isOpen());
    await page.evaluate(() => window.speak(1));
    await button.dispatchEvent("pointerup", thumb);
    await button.dispatchEvent("click");
    await expect.poll(() => isOpen(page)).toBe(false);
    await expect(box(page)).toHaveValue(/talking to his fridge\.?/);
    await button.tap();
    await expect(button).toHaveAttribute("data-stays", "");
    await page.waitForFunction(() => window.isOpen());
    await settled(page);
    await page.screenshot({ path: join(PICTURES, `stays-phone-${browserName}.png`) });
    await button.tap();
    await expect.poll(() => isOpen(page)).toBe(false);
  });
});
