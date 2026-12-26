import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { type BrowserContext, expect, type Page, test } from "../src/test/browser";
import { base, benchIsCurrent, caretAtEnd, launch, settled, Studio } from "./studio";

const wait = (ms: number) => new Promise<void>((done) => setTimeout(done, ms));
const text = (page: Page, studio: Studio, index = 0) => studio.field(page, index).inputValue();

/** Loses the line to the studio and nothing else, so everything on the device goes on. */
async function offline(context: BrowserContext, off: boolean): Promise<void> {
  await context.setOffline(off);
}

test.describe("1. closing right after a keystroke", () => {
  test("keeps the keystroke, 0 to 25 ms later", async ({ playwright, browserName }) => {
    test.setTimeout(120_000);
    const studio = await Studio.create();
    const profile = mkdtempSync(join(tmpdir(), "alm-words-"));
    const lost: number[] = [];
    let words = "Line 0.";
    for (let round = 0; round < 15; round += 1) {
      const delay = [0, 5, 10, 15, 25][round % 5] ?? 0;
      const context = await launch(playwright[browserName], profile);
      const page = await studio.open(context);
      if ((await text(page, studio)) !== words) lost.push(round - 1);
      words = await text(page, studio);
      await caretAtEnd(studio.field(page));
      // The studio must not be what saves it.
      await page.route("**/api/changes", (route) => route.abort());
      await page.keyboard.type(String.fromCharCode(97 + round));
      words += String.fromCharCode(97 + round);
      await wait(delay);
      await context.close();
    }
    const context = await launch(playwright[browserName], profile);
    const page = await studio.open(context);
    expect(lost, "rounds that lost their keystroke").toEqual([]);
    expect(await text(page, studio)).toBe(words);
    await settled(page);
    expect(await studio.line(studio.beats[0] ?? "")).toBe(words);
    await context.close();
    rmSync(profile, { recursive: true, force: true });
  });

  test("keeps it when only the tab closes and another opens at once", async ({ context }) => {
    const studio = await Studio.create();
    const first = await studio.open(context);
    const second = await studio.open(context);
    await caretAtEnd(studio.field(first));
    await context.route("**/api/changes", (route) => route.abort());
    await first.keyboard.type(" Bye");
    await first.close();
    await context.unroute("**/api/changes");
    // Nobody reloads. The tab that is still open takes the edit over and sends it.
    await expect(studio.field(second)).toHaveValue("Line 0. Bye");
    await expect.poll(() => studio.line(studio.beats[0] ?? "")).toBe("Line 0. Bye");
  });
});

test.describe("2. a line deleted under the caret", () => {
  test("keeps every key, keeps the caret, and offers it back in place", async ({ context }) => {
    const studio = await Studio.create();
    const page = await studio.open(context);
    const beat = studio.beats[0] ?? "";
    await caretAtEnd(studio.field(page));
    await page.keyboard.type(" once a", { delay: 20 });
    await studio.agentDeletes(beat);
    await expect.poll(() => page.evaluate((id) => window.words.replica.serverCopy(id)?.deleted, beat)).toBe(true);
    await page.keyboard.type(" cat called Clarence", { delay: 20 });
    await expect(studio.field(page)).toBeFocused();
    expect(await text(page, studio)).toBe("Line 0. once a cat called Clarence");
    expect(await page.locator("body").getAttribute("data-captured")).toBeNull();
    const recovery = page.getByRole("group", { name: "This was deleted" });
    await expect(recovery).toBeVisible();
    await expect(page.locator(".lost-words")).toHaveCount(0);
    await recovery.getByRole("button", { name: "Put it back" }).click();
    await settled(page);
    expect(await studio.line(beat)).toBe("Line 0. once a cat called Clarence");
  });
});

test.describe("3. two offline bursts and one edit from the crew", () => {
  for (const choice of ["Keep mine", "Use this one"]) {
    test(`asks once, and "${choice}" settles it`, async ({ context }) => {
      const studio = await Studio.create();
      const page = await studio.open(context);
      const beat = studio.beats[0] ?? "";
      await caretAtEnd(studio.field(page));
      await offline(context, true);
      await page.keyboard.type(" one");
      await wait(900);
      await page.keyboard.type(" two");
      await wait(900);
      await studio.agentWrites(beat, "The crew's line.");
      await offline(context, false);
      const both = page.getByRole("group", { name: "Two versions of this text" });
      await expect(both).toHaveCount(1);
      await both.getByRole("button", { name: choice }).click();
      const expected = choice === "Keep mine" ? "Line 0. one two" : "The crew's line.";
      await expect(studio.field(page)).toHaveValue(expected);
      await settled(page);
      await expect(both).toHaveCount(0);
      await expect(studio.field(page)).toHaveValue(expected);
      expect(await studio.line(beat)).toBe(expected);
    });
  }
});

test.describe("4. a device with no room", () => {
  const fillDisk = () => {
    IDBObjectStore.prototype.put = () => {
      throw new DOMException("full", "QuotaExceededError");
    };
  };

  test("does not call edits safe when only the window has them", async ({ context }) => {
    const studio = await Studio.create();
    const page = await studio.open(context);
    await page.evaluate(fillDisk);
    await page.evaluate(() => {
      Storage.prototype.setItem = () => {
        throw new DOMException("full", "QuotaExceededError");
      };
    });
    await offline(context, true);
    await caretAtEnd(studio.field(page));
    await page.keyboard.type(" hello");
    await expect(page.locator(".status-line")).toContainText("no room left");
    await expect(page.locator(".status-line")).not.toContainText("safe");
  });

  test("keeps edits through reloads until IndexedDB has them", async ({ context }) => {
    const studio = await Studio.create();
    let page = await studio.open(context);
    await context.route("**/api/changes", (route) => route.abort());
    await page.evaluate(fillDisk);
    await caretAtEnd(studio.field(page));
    await page.keyboard.type(" hello");
    await page.close();
    // It opens and closes once while the disk is still full.
    page = await context.newPage();
    await page.addInitScript(fillDisk);
    await benchIsCurrent(page);
    await page.goto(`${base()}/e2e/bench.html?project=${studio.project}`);
    await wait(600);
    await page.close();
    await context.unroute("**/api/changes");
    page = await studio.open(context);
    await expect(studio.field(page)).toHaveValue("Line 0. hello");
    await settled(page);
    expect(await studio.line(studio.beats[0] ?? "")).toBe("Line 0. hello");
  });
});

test("5. Cmd+Z during a collision, then redo, brings the words back", async ({ context }) => {
  const studio = await Studio.create();
  const page = await studio.open(context);
  const beat = studio.beats[0] ?? "";
  await caretAtEnd(studio.field(page));
  await offline(context, true);
  await page.keyboard.type(" mine");
  await studio.agentWrites(beat, "Theirs.");
  await wait(900);
  await offline(context, false);
  await expect(page.getByRole("group", { name: "Two versions of this text" })).toBeVisible();
  await page.keyboard.press("ControlOrMeta+z");
  await expect(studio.field(page)).toHaveValue("Theirs.");
  await page.keyboard.press("ControlOrMeta+Shift+z");
  await expect(studio.field(page)).toHaveValue("Line 0. mine");
  await settled(page);
  expect(await studio.line(beat)).toBe("Line 0. mine");
});

test("6. an idea the studio refuses stays, says why, and can go again", async ({ context }) => {
  const page = await context.newPage();
  const words = `A lighthouse keeper with vertigo ${Date.now()}`;
  let refusing = true;
  await context.route("**/api/changes", (route) =>
    refusing
      ? route.fulfill({ status: 422, json: { error: { code: "invalid", message: "The studio is being difficult." } } })
      : route.continue(),
  );
  await page.goto(base());
  await page.getByRole("textbox", { name: "A new idea" }).fill(words);
  await page.keyboard.press("Enter");
  const card = page.getByRole("alertdialog");
  await expect(card).toContainText("The studio is being difficult.");
  await expect(card).toContainText(words);
  await page.reload();
  await expect(card).toContainText(words);
  refusing = false;
  await card.getByRole("button", { name: "Try again" }).click();
  await expect(card).toHaveCount(0);
  await expect
    .poll(async () => JSON.stringify(await (await fetch(`${base()}/api/sync?scope=studio`)).json()).includes(words))
    .toBe(true);
});

test("7. undo in one field leaves the text under the caret in another alone", async ({ context }) => {
  const studio = await Studio.create();
  const page = await studio.open(context);
  await caretAtEnd(studio.field(page, 0));
  await page.keyboard.type(" edited");
  await settled(page);
  await caretAtEnd(studio.field(page, 1));
  await studio.elsewhere(studio.beats[1] ?? "", "Something else entirely.");
  await expect.poll(() => page.evaluate((id) => window.words.get("beat", id)?.data.line, studio.beats[1])).toBe("Something else entirely.");
  await expect(studio.field(page, 1)).toHaveValue("Line 1.");
  await page.keyboard.press("ControlOrMeta+z");
  await expect(studio.field(page, 0)).toHaveValue("Line 0.");
  await expect(studio.field(page, 1)).toHaveValue("Line 1.");
});

test("8. every kind of idea and the Capture button are in sight on a phone", async ({ browser }) => {
  for (const width of [390, 360]) {
    const context = await browser.newContext({ viewport: { width, height: 844 } });
    const page = await context.newPage();
    await page.goto(base());
    await page.getByRole("textbox", { name: "A new idea" }).fill("Two ghosts share a flat");
    for (const kind of ["Video / Film", "Presentation", "Image", "Meme"]) {
      const box = await page.locator(".idea .segmented label", { hasText: kind }).boundingBox();
      expect(box && box.x >= 0 && box.x + box.width <= width, `${kind} at ${width}`).toBe(true);
    }
    const button = page.locator(".idea-send");
    await expect(button).toBeInViewport({ ratio: 1 });
    expect(await button.evaluate((element) => getComputedStyle(element).fontSize)).not.toBe("0px");
    await expect(button).toContainText("Capture");
    await context.close();
  }
});

test("9. Escape closes the capture sheet in one press and keeps the words", async ({ context }) => {
  const page = await context.newPage();
  await page.goto(`${base()}/projects`);
  await expect(page.getByRole("heading", { name: "Projects" })).toBeVisible();
  await page.keyboard.press("c");
  const sheet = page.getByRole("dialog", { name: "Capture an idea" });
  await sheet.getByRole("textbox").pressSequentially("Half an idea");
  await page.keyboard.press("Escape");
  await expect(sheet).toHaveCount(0);
  await page.keyboard.press("c");
  await expect(sheet.getByRole("textbox")).toHaveValue("Half an idea");
});

test("10. the first click on a choice counts, though leaving the line moves the page", async ({ context }) => {
  const studio = await Studio.create();
  const page = await studio.openScript(context);
  // On a phone the empty speaker above a line shows only while he is in it.
  await page.setViewportSize({ width: 390, height: 844 });
  const beat = studio.beats[1] ?? "";
  const field = page.locator(`[data-beat="${beat}"] .field-line textarea`);
  await caretAtEnd(field);
  await studio.agentWrites(beat, "Completely different agent line, and a good deal longer than the one that he was looking at, so it wraps. ".repeat(3));
  await expect.poll(() => page.evaluate(() => fetch("/api/health").then((answer) => answer.ok))).toBe(true);
  await wait(500);
  await expect(field).toHaveValue("Line 1.");
  await field.evaluate((element: HTMLTextAreaElement) => element.setSelectionRange(4, 4));
  await page.keyboard.press("Enter");
  await expect(field).toHaveValue("Line 1.");
  const both = page.getByRole("group", { name: "Two versions of this text" });
  const box = await both.getByRole("button", { name: "Keep mine" }).boundingBox();
  if (!box) throw new Error("The button is not on screen.");
  // A hand does not find the button again after the page has moved, so neither does this.
  await page.mouse.move(box.x + box.width / 2, box.y + box.height - 3);
  await page.mouse.down();
  await wait(80);
  await page.mouse.up();
  await expect(both).toHaveCount(0);
  await expect.poll(() => studio.line(beat)).toBe("Line 1.");
  await expect(field).toBeFocused();
});

test("11. what a closed tab left never covers what he wrote after it", async ({ context }) => {
  const studio = await Studio.create();
  const page = await studio.open(context);
  const other = await studio.open(context);
  await caretAtEnd(studio.field(other));
  await other.keyboard.type(" once");
  await settled(other);
  await expect(studio.field(page)).toHaveValue("Line 0. once");
  await offline(context, true);
  await other.keyboard.press("ControlOrMeta+z");
  await expect(studio.field(other)).toHaveValue("Line 0.");
  await caretAtEnd(studio.field(page));
  await page.keyboard.type(" upon a time");
  await wait(900);
  await other.close();
  // Long enough for this tab to take over what the other one had not sent.
  await expect.poll(() => page.evaluate(() => window.words.waitingCount)).toBe(2);
  await expect(studio.field(page)).toHaveValue("Line 0. once upon a time");
  await page.locator("[data-scene] textarea").first().focus();
  await expect(studio.field(page)).toHaveValue("Line 0. once upon a time");
  await offline(context, false);
  // The undo went first, so the two really disagree, and he is asked.
  await page.getByRole("group", { name: "Two versions of this text" }).getByRole("button", { name: "Keep mine" }).click();
  await settled(page);
  expect(await studio.line(studio.beats[0] ?? "")).toBe("Line 0. once upon a time");
});

test("a hard kill of the whole browser", async ({ playwright, browserName }) => {
  test.skip(browserName !== "chromium", "WebKit's processes cannot be told apart to kill them.");
  test.setTimeout(120_000);
  const studio = await Studio.create();
  const kept: Record<string, boolean> = {};
  for (const delay of [0, 5, 10, 25, 50, 100]) {
    const profile = mkdtempSync(join(tmpdir(), "alm-kill-"));
    const context = await launch(playwright[browserName], profile);
    const page = await studio.open(context);
    const before = await text(page, studio);
    await caretAtEnd(studio.field(page));
    await page.route("**/api/changes", (route) => route.abort());
    await page.keyboard.type(`+${delay}`);
    await wait(delay);
    const processes = execFileSync("pgrep", ["-f", profile], { encoding: "utf8" }).trim().split("\n");
    for (const pid of processes) {
      try {
        process.kill(Number(pid), "SIGKILL");
      } catch {
        // It went down with its parent.
      }
    }
    await context.close().catch(() => undefined);
    const again = await launch(playwright[browserName], profile);
    const after = await studio.open(again);
    kept[`${delay} ms`] = (await text(after, studio)) === `${before}+${delay}`;
    await settled(after);
    await again.close();
    rmSync(profile, { recursive: true, force: true });
  }
  console.log("hard kill, kept after:", JSON.stringify(kept));
  // Nothing can promise 0 ms against SIGKILL. From 25 ms on, it must hold.
  expect(kept).toMatchObject({ "25 ms": true, "50 ms": true, "100 ms": true });
});
