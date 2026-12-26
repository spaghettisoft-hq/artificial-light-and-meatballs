import { randomUUID } from "node:crypto";
import { expect, test } from "../src/test/browser";
import { base, Studio } from "./studio";
import { DEVICES, tooSmall } from "./thumb";

/*
 * What a thumb needs, at the sizes of the director's phone and tablet. It cannot stand in for mobile
 * Safari: the keyboard, the first tap and the notch only exist there.
 */

for (const [device, viewport] of Object.entries(DEVICES)) {
  test.describe(device, () => {
    test.use({ viewport, hasTouch: true, isMobile: true });

    test("gives every control room for a thumb, and fits the width", async ({ page }) => {
      const studio = await Studio.create();
      for (const room of ["write", "board", "review"]) {
        await page.goto(`${base()}/p/${studio.project}/${room}`);
        await expect(page.locator(".room > *")).toBeVisible();
        await expect(page.locator(".alm-strip canvas")).toBeVisible();
        expect(await tooSmall(page), room).toEqual([]);
        expect(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth), room).toBe(true);
      }
    });

    test("shuts a menu on the second press of its button", async ({ page }) => {
      const studio = await Studio.create();
      await page.goto(`${base()}/p/${studio.project}/script`);
      for (const name of ["More for this project", "More for this scene"]) {
        const button = page.getByRole("button", { name });
        await button.tap();
        await expect(page.getByRole("menu")).toBeVisible();
        await button.tap();
        await expect(page.getByRole("menu")).toBeHidden();
      }
    });

    test("lets him press anywhere in the crew's field, after the library too", async ({ page }) => {
      const studio = await Studio.create();
      await page.goto(`${base()}/library`);
      await expect(page.locator(".library-tabs")).toBeVisible();
      // By links, so the library's styles stay.
      await page.locator('.rail a[href="/projects"]').tap();
      // Other tests add films meanwhile, and each one moves the others, even under a thumb.
      await expect(page.locator(".shelves .cover-link").first()).toBeVisible();
      await page.evaluate((href) => {
        const link = Object.assign(document.createElement("a"), { href });
        document.body.append(link);
        link.click();
        link.remove();
      }, `/p/${studio.project}`);
      await page.getByRole("button", { name: /crew/i }).tap();
      const box = await page.getByRole("textbox", { name: "Ask the crew" }).boundingBox();
      expect(box?.width).toBeGreaterThan(300);
    });

    test("keeps the whole of a new outro's field for writing", async ({ page }) => {
      const studio = await Studio.create();
      const data = { name: "Touch", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] };
      const id = randomUUID();
      await studio.write("Add a kit", [{ op: "create", kind: "brand", id, projectId: null, data }]);
      await page.goto(`${base()}/brands/${id}`);
      await page.getByRole("button", { name: "an intro or an outro" }).tap();
      const field = page.getByRole("textbox", { name: "Write an outro" });
      await field.tap();
      await page.keyboard.type("It is ready when it is ready, and not one single minute before that");
      const stolen = await field.evaluate((element) => {
        element.scrollIntoView({ block: "center" });
        const { left, top, width, height } = element.getBoundingClientRect();
        return Array.from({ length: Math.floor(height) - 1 }, (_, y) => document.elementFromPoint(left + width / 2, top + y + 1)).filter((hit) => hit !== element).length;
      });
      expect(stolen).toBe(0);
    });

    test("keeps the field he writes in above the keyboard, also in a project without rooms", async ({ page }) => {
      const id = randomUUID();
      const data = { type: "image", title: "Poster", idea: "Supper on the roof.", stage: "idea", workspace: "studio", fps: 24, aspect: "1:1", archived: false };
      await (await Studio.create()).write("An idea", [{ op: "create", kind: "project", id, projectId: null, data }]);
      await page.goto(`${base()}/p/${id}`);
      const field = page.locator(".room textarea").first();
      await field.tap();
      const left = viewport.height - 330;
      // A browser on a desk has no keyboard to show, so the window says what an iPhone's would.
      await page.evaluate((height) => {
        const view = window.visualViewport;
        if (!view) return;
        Object.defineProperty(view, "height", { value: height });
        view.dispatchEvent(new Event("resize"));
      }, left);
      await expect(page.locator(":root[data-keyboard]")).toBeAttached();
      const room = await page.locator(".room").boundingBox();
      expect((room?.y ?? 0) + (room?.height ?? 0)).toBeCloseTo(left, 0);
      await expect(field).toBeFocused();
      const box = await field.boundingBox();
      expect(box?.y).toBeGreaterThanOrEqual(0);
      expect((box?.y ?? 0) + (box?.height ?? 0)).toBeLessThanOrEqual(left);
    });

    test("never styles a hover where nothing can hover", async ({ page }) => {
      await page.goto(base());
      await expect(page.locator(".rail")).toBeVisible();
      const left = await page.evaluate(() => {
        const selectors = (rules: CSSRuleList): string[] =>
          [...rules].flatMap((rule) => [
            ...(rule instanceof CSSStyleRule ? [rule.selectorText] : []),
            ...("cssRules" in rule ? selectors(rule.cssRules as CSSRuleList) : []),
          ]);
        return [...document.styleSheets].flatMap((sheet) => selectors(sheet.cssRules)).filter((each) => /:hover/.test(each) && !each.includes("[data-touch]"));
      });
      expect(left).toEqual([]);
      expect(await page.evaluate(() => document.documentElement.hasAttribute("data-touch"))).toBe(true);
    });

    test("leaves the keyboard down when he passes through Home", async ({ page }) => {
      const field = page.getByRole("textbox", { name: "A new idea" });
      await page.goto(base());
      await expect(field).toBeFocused();
      await page.goto(`${base()}/projects`);
      await page.locator('.rail a[href="/"]').tap();
      await expect(field).toBeVisible();
      await expect(field).not.toBeFocused();
    });
  });
}
