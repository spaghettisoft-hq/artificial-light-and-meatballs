import { execFileSync } from "node:child_process";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, test } from "../../test/browser";
import { launch } from "../../../e2e/studio";
import { CutFilm, framesOf, placeOf, spanOf } from "./room";

const WORDS = "He never stops to think, so there is never a pause long enough for a save, and then somebody pulls the plug out of the wall on him.";

/** Everything the browser runs, at once, as when the power goes. */
function kill(profile: string): void {
  for (const pid of execFileSync("pgrep", ["-f", profile], { encoding: "utf8" }).trim().split("\n")) {
    try {
      process.kill(Number(pid), "SIGKILL");
    } catch {
      // It went down with its parent.
    }
  }
}

test("a title has every letter after the browser is killed while he types", async ({ playwright, browserName }) => {
  test.skip(browserName !== "chromium", "WebKit's processes cannot be told apart to kill them.");
  const profile = mkdtempSync(join(tmpdir(), "alm-kill-"));
  const film = await CutFilm.find();
  try {
    const context = await launch(playwright[browserName], profile);
    const page = await context.newPage();
    await film.open(page);
    const cut = await film.freshCut(page);
    const title = cut.data.sections.findLast((section) => section.type === "card" && section.template === "title");
    if (!title) throw new Error("The demo has no title.");
    const { at, frames } = spanOf(cut, title.id);
    const place = await placeOf(page, at + frames / 2, framesOf(cut));
    await page.mouse.click(place.x, place.y);
    const field = page.locator(".card-editor [data-slot=title]");
    await field.click();
    await page.keyboard.press("ControlOrMeta+a");
    await page.keyboard.type(WORDS, { delay: 55 });
    // Long enough for a disk to answer, and not for a pause in his typing.
    await page.waitForTimeout(50);
    kill(profile);
    await context.close().catch(() => undefined);

    const again = await launch(playwright[browserName], profile);
    const after = await again.newPage();
    await film.open(after, `?cut=${cut.id}`);
    const now = async () => (await film.cuts()).find(({ id }) => id === cut.id)?.data.sections.find(({ id }) => id === title.id);
    const kept = async () => {
      const card = await now();
      return card?.type === "card" ? card.text.title : undefined;
    };
    await expect.poll(kept).toBe(WORDS);
    await again.close();
  } finally {
    rmSync(profile, { recursive: true, force: true });
  }
});
