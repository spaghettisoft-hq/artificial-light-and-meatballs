/** An element that index.html has. One that is missing is a mistake in the page, and says which. */
export function find<T extends Element>(selector: string, inside: ParentNode = document): T {
  const found = inside.querySelector<T>(selector);
  if (!found) throw new Error(`The page has no ${selector}.`);
  return found;
}
export const findAll = <T extends Element>(selector: string, inside: ParentNode = document): T[] => [...inside.querySelectorAll<T>(selector)];

export const calm = matchMedia("(prefers-reduced-motion: reduce)");
export const isCalm = (): boolean => calm.matches;
/** The page has one column here. style.css has the same width. */
export const narrow = matchMedia("(max-width: 56.25em)");
export const clamp = (value: number, least = 0, most = 1): number => Math.min(most, Math.max(least, value));

/** Everything that moves by itself does so in one loop. */
const each: (() => void)[] = [];
export function everyFrame(run: () => void): void {
  if (each.push(run) > 1) return;
  const loop = (): void => {
    requestAnimationFrame(loop);
    for (const one of each) one();
  };
  requestAnimationFrame(loop);
}

/** Whether any of it can be seen, with a little to spare. */
export function isNear(element: Element): boolean {
  const { top, bottom } = element.getBoundingClientRect();
  return bottom > -80 && top < innerHeight + 80;
}

export function whenSeen(element: Element, tell: (isSeen: boolean) => void): void {
  new IntersectionObserver((entries) => tell(entries.at(-1)?.isIntersecting === true), { threshold: 0.2 }).observe(element);
}
