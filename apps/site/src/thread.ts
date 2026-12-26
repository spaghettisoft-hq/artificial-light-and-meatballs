import { everyFrame, find, findAll, isCalm, narrow } from "./page.ts";
import { lens } from "./projectionist.ts";

type Point = { x: number; y: number };
/** Along the thread: how far down the page it has been by then, how long it is by then, and where it is. */
type Mark = Point & { deepest: number; length: number };

const EVERY = 12;
/** The lens of the small projector in the app's corner, as parts of its window. */
const APP_LENS = { x: 0.031, y: 0.041 };

/**
 * One thread of light ties the page together, as it does in the writers' room. It leaves the Projectionist's lens, goes
 * into the lens in the app's window, comes out on the other side and runs along the steps. It is drawn as far as
 * somebody has read. With one column there is no room beside the words, and no thread.
 */
export function startThread(): void {
  const main = find("main");
  const svg = find<SVGSVGElement>("#thread");
  const [way, lit, tip, stops] = [find<SVGPathElement>(".way", svg), find<SVGPathElement>(".lit", svg), find<SVGCircleElement>(".tip", svg), find<SVGGElement>(".stops", svg)];
  let marks: Mark[] = [];
  let long = 0;
  let drawn = 0;
  let heights: number[] = [];

  function lay(): void {
    if (narrow.matches) return;
    const page = main.getBoundingClientRect();
    const boxOf = (element: Element) => {
      const { left, top, right, bottom, width, height } = element.getBoundingClientRect();
      return { left: left - page.left, top: top - page.top, right: right - page.left, bottom: bottom - page.top, width, height };
    };
    const glass = lens();
    const start = { x: glass.x - page.left, y: glass.y - page.top };
    const title = boxOf(find(".turn h2"));
    const app = boxOf(find("#table-window"));
    const note = boxOf(find("#bill-note"));
    const steps = findAll(".step h2").map(boxOf);
    const saves = boxOf(find("#saves-title"));
    const [first, last] = [steps[0], steps.at(-1)];
    if (!first || !last) return;

    const edge = Math.max(14, app.left - 34);
    const into = { x: app.left + app.width * APP_LENS.x - 14, y: app.top + app.height * APP_LENS.y };
    const far = Math.min(page.width - 14, app.right + 40);
    const out = app.top + app.height / 2;
    const under = note.bottom + 60;
    const beside = first.left - 40;
    const end = saves.top - 110;
    const path = [
      `M${start.x} ${start.y}C${start.x + 190} ${start.y + 40} ${start.x + 210} ${title.top - 260} ${start.x - 60} ${title.top - 170}`,
      `S${edge} ${title.top - 130} ${edge} ${title.top - 20}V${into.y - 70}Q${edge} ${into.y} ${into.x} ${into.y}`,
      `M${app.right} ${out}Q${far} ${out} ${far} ${out + 60}V${under - 80}Q${far} ${under} ${far - 110} ${under}`,
      `H${beside + 120}Q${beside} ${under} ${beside} ${under + 110}V${end - 80}Q${beside} ${end} ${beside + 90} ${end}H${page.width + 40}`,
    ].join("");
    svg.setAttribute("viewBox", `0 0 ${page.width} ${page.height}`);
    for (const one of [way, lit]) one.setAttribute("d", path);
    const light = find("#thread-light", svg);
    light.setAttribute("y1", String(start.y));
    light.setAttribute("y2", String(start.y + 900));

    long = lit.getTotalLength();
    lit.style.strokeDasharray = String(long);
    lit.style.strokeDashoffset = String(long - drawn);
    marks = [];
    let deepest = 0;
    for (let length = 0; length <= long; length += EVERY) {
      const { x, y } = lit.getPointAtLength(length);
      deepest = Math.max(deepest, y);
      marks.push({ x, y, length, deepest });
    }
    heights = steps.map(({ top }) => top + 26);
    stops.replaceChildren(
      ...heights.map((y) => {
        const stop = document.createElementNS("http://www.w3.org/2000/svg", "circle");
        for (const [name, value] of Object.entries({ cx: beside, cy: y, r: 7 })) stop.setAttribute(name, String(value));
        return stop;
      }),
    );
  }

  everyFrame(() => {
    if (narrow.matches || marks.length === 0) return;
    const read = innerHeight * 0.62 - main.getBoundingClientRect().top;
    const reached = scrollY < 8 ? 0 : (marks.find(({ deepest }) => deepest >= read) ?? marks.at(-1))?.length ?? 0;
    if (reached === drawn) return;
    drawn = isCalm() || Math.abs(reached - drawn) < 0.5 ? reached : drawn + (reached - drawn) * 0.1;
    lit.style.strokeDashoffset = String(long - drawn);
    const here = marks[Math.min(marks.length - 1, Math.round(drawn / EVERY))];
    if (!here) return;
    tip.setAttribute("cx", String(here.x));
    tip.setAttribute("cy", String(here.y));
    tip.toggleAttribute("data-on", drawn > 6 && drawn < long - 20);
    for (const [index, stop] of [...stops.children].entries()) stop.toggleAttribute("data-on", here.deepest >= (heights[index] ?? Number.POSITIVE_INFINITY));
  });

  lay();
  // Fonts, pictures and the width of the window all move what it goes by.
  new ResizeObserver(lay).observe(main);
}
