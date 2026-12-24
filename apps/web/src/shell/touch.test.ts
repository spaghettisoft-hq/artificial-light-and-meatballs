import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { adaptToTouch, coveredHeight, isTouch } from "./touch";

const root = document.documentElement;

describe("room for the on-screen keyboard", () => {
  it("counts the keyboard, and not a hardware keyboard's bar or a pinch", () => {
    expect(coveredHeight(714, { height: 384, scale: 1 })).toBe(330);
    expect(coveredHeight(714, { height: 659, scale: 1 })).toBe(0);
    // Safari on a phone on its side, with its tabs showing.
    expect(coveredHeight(292, { height: 0, scale: 1 })).toBe(236);
    // Pinched in to double, half the page is on screen and nothing covers it.
    expect(coveredHeight(714, { height: 357, scale: 2 })).toBe(0);
  });

  describe("on a page", () => {
    const view = Object.assign(new EventTarget(), { height: 714, scale: 1 });
    const show = (height: number) => {
      view.height = height;
      view.dispatchEvent(new Event("resize"));
    };

    beforeEach(() => {
      vi.stubGlobal("visualViewport", view);
      vi.stubGlobal("matchMedia", (media: string) => Object.assign(new EventTarget(), { matches: media === "(hover: none)" }));
      vi.spyOn(root, "clientHeight", "get").mockReturnValue(714);
      vi.spyOn(window, "scrollTo").mockImplementation(() => undefined);
    });

    afterEach(() => {
      vi.unstubAllGlobals();
      vi.restoreAllMocks();
    });

    it("gives the app what is left, brings the field into sight, and gives it all back after", () => {
      adaptToTouch();
      expect(isTouch()).toBe(true);
      const field = document.body.appendChild(document.createElement("textarea"));
      const reveal = vi.spyOn(field, "scrollIntoView").mockImplementation(() => undefined);
      field.focus();

      show(384);
      expect(root.style.getPropertyValue("--keyboard")).toBe("330px");
      expect(root.hasAttribute("data-keyboard")).toBe(true);
      expect(window.scrollTo).toHaveBeenCalledWith(0, 0);
      expect(reveal).toHaveBeenCalledOnce();

      // Safari reports again as it settles. Only a new size moves his line.
      show(384);
      expect(reveal).toHaveBeenCalledOnce();

      show(714);
      expect(root.style.getPropertyValue("--keyboard")).toBe("0px");
      expect(root.hasAttribute("data-keyboard")).toBe(false);

      // Safari's own keyboard, for Find on Page.
      field.blur();
      show(384);
      expect(root.hasAttribute("data-keyboard")).toBe(false);

      // It went away while he was in another app.
      field.focus();
      show(384);
      expect(root.hasAttribute("data-keyboard")).toBe(true);
      view.height = 714;
      document.dispatchEvent(new Event("visibilitychange"));
      expect(root.hasAttribute("data-keyboard")).toBe(false);
      field.remove();
    });

    it("counts words he types on a picture", () => {
      adaptToTouch();
      const words = document.body.appendChild(document.createElement("p"));
      words.tabIndex = 0;
      words.focus();
      show(384);
      expect(root.hasAttribute("data-keyboard")).toBe(false);
      // jsdom has no word for it.
      Object.defineProperty(words, "isContentEditable", { value: true });
      Object.defineProperty(words, "scrollIntoView", { value: () => undefined });
      show(384);
      expect(root.style.getPropertyValue("--keyboard")).toBe("330px");
      words.remove();
      show(714);
    });
  });
});
