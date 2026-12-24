import type { Page } from "../src/test/browser";

/**
 * Controls that are hard to hit. 44 points is the aim. Where two controls touch, such as a card's
 * picture and the row under it, they share the space, so what fails is less than 34. A dot on the
 * strip is as big as fits. One that is half scrolled away is whole once he scrolls.
 */
export const tooSmall = (page: Page) =>
  page.evaluate(() => {
    const found: string[] = [];
    const isCut = (element: HTMLElement): boolean => {
      const own = element.getBoundingClientRect();
      for (let box = element.parentElement; box; box = box.parentElement) {
        if (!/auto|scroll/.test(getComputedStyle(box).overflow)) continue;
        const view = box.getBoundingClientRect();
        if (own.top < view.top || own.bottom > view.bottom || own.left < view.left || own.right > view.right) return true;
      }
      return false;
    };
    for (const element of document.querySelectorAll<HTMLElement>("button:not(.alm-strip-pin), a[href], label:has(input)")) {
      const { left, top, width, height } = element.getBoundingClientRect();
      const [x, y] = [left + width / 2, top + height / 2];
      const lands = (dx: number, dy: number) => {
        const hit = document.elementFromPoint(x + dx, y + dy);
        return hit !== null && (hit === element || element.contains(hit));
      };
      if (width === 0 || !lands(0, 0) || isCut(element)) continue;
      const reach = (dx: number, dy: number) => {
        let far = 0;
        while (far < 30 && lands(dx * (far + 1), dy * (far + 1))) far += 1;
        return far;
      };
      const [wide, high] = [reach(-1, 0) + reach(1, 0) + 1, reach(0, -1) + reach(0, 1) + 1];
      if (wide < 34 || high < 34) found.push(`${element.getAttribute("aria-label") ?? element.textContent} ${wide}x${high}`);
    }
    return found;
  });

/** The director's phone and tablet. */
export const DEVICES = { phone: { width: 402, height: 714 }, tablet: { width: 834, height: 1110 } };
