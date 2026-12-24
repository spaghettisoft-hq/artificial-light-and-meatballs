import { expect, type Page, spliceyIsOn, test } from "../../test/browser";
import { DEVICES, tooSmall } from "../../../e2e/thumb";
import { begin, open, options, versionsOf, words } from "./room";

/* What a thumb needs in this room. `e2e/touch.e2e.ts` does the same for the others. */

for (const [device, viewport] of Object.entries(DEVICES)) {
  test.describe(device, () => {
    test.use({ viewport, hasTouch: true, isMobile: true });
    test.skip(({ browserName }) => browserName === "webkit", "The room is the same, and one browser is enough to measure it.");

    const fits = async (page: Page, where: string) => {
      const tools = page.locator(".desk-tools");
      expect.soft(await tooSmall(page), where).toEqual([]);
      if (await tools.isVisible()) {
        await tools.evaluate((element) => element.scrollTo(0, element.scrollHeight));
        expect.soft(await tooSmall(page), `${where}, further down`).toEqual([]);
        await tools.evaluate((element) => element.scrollTo(0, 0));
      }
      expect.soft(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), where).toBe(true);
    };

    test("makes a poster with a thumb", async ({ page }) => {
      const projectId = await begin("Supper on the roof. Friday at eight");
      await open(page, `/p/${projectId}`);
      await expect(options(page)).toHaveCount(5);
      await fits(page, "start");
      await options(page).nth(0).tap();
      await expect(page.locator(".desk-frame")).toBeVisible();
      await page.waitForFunction(() => document.getAnimations().every(({ playState }) => playState !== "running"));
      await fits(page, "desk");
      await expect.poll(() => spliceyIsOn(page.getByRole("button", { name: "Export", exact: true }))).toBe(false);
      await words(page, "title").tap();
      await page.keyboard.press("ControlOrMeta+a");
      await page.keyboard.type("Late supper");
      await page.keyboard.press("Escape");
      await expect.poll(async () => (await versionsOf(projectId))[0]?.version.words.title).toBe("Late supper");
      await page.getByRole("button", { name: "Export" }).tap();
      await expect(page.getByRole("button", { name: /^Export (the file|for yourself)/ })).toBeVisible();
      await fits(page, "export");
      await page.keyboard.press("Escape");
      await page.getByRole("button", { name: "Make every size" }).tap();
      await expect(page.locator(".size")).toHaveCount(5);
      await fits(page, "sizes");

      // As `shell/touch.ts` says it when the keyboard is up.
      await words(page, "title").tap();
      await page.evaluate(() => {
        document.documentElement.dataset.keyboard = "";
        document.documentElement.style.setProperty("--keyboard", "300px");
      });
      await expect(page.locator(".desk-side")).toBeHidden();
      const frame = await page.locator(".desk-frame").boundingBox();
      expect(frame?.height).toBeGreaterThan(220);
      expect((frame?.y ?? 0) + (frame?.height ?? 0)).toBeLessThanOrEqual(viewport.height - 300);
    });
  });
}
