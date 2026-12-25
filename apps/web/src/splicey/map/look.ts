import type { Thing } from "../../protocol/splicey";
import type { Kind } from "../../ui/is";
import { commandsNow } from "../../shell/commands";
import type { Store } from "../../store";
import { stripOf } from "../../player/strip/known";
import { type Box, isEmptyBox, overlap } from "./boxes";
import { brief, type Facts, factsOf, secondsAt, slug } from "./facts";
import type { Names } from "./names";

/** Something on the director's screen that means something, and where it is in the page. */
export type Seen = {
  thing: Thing;
  box: Box;
  /** What it is among all things, on any page. */
  key: string;
  /** None for a command, and for a line that is only on the timeline. */
  element?: HTMLElement | undefined;
  /** What is pressed, when that isn't the element itself. */
  press?: HTMLElement | undefined;
  /** What a press does, when that is no click. */
  act?: (() => void) | undefined;
  /** The thing around it. */
  of?: Seen | undefined;
};

const PRESSABLE = "button, a[href], select, [role=button], [role^=menuitem], [role=option], [role=switch], [role=checkbox], [role=tab], input:is([type=checkbox], [type=radio], [type=range])";
const TEXT = "textarea, input:not([type]), input:is([type=text], [type=search], [type=number], [type=url])";
/** He is no part of the page he looks at. */
const NOT_THERE = ".splicey, .splicey-mark, [inert], [hidden]";
const STRIP = ".alm-strip";

/** A long list is only so much help. */
const MOST_AWAY = 40;

/**
 * What is in the lists of the page and out of view, so that he knows it is there. Only the things themselves, and
 * nothing inside of them. A press brings one on the screen and does no more.
 */
export function thingsAway(root: HTMLElement, store: Store, names: Names, shown: ReadonlySet<Element>): Seen[] {
  const found: (Seen & { far: number })[] = [];
  const known = new Set<Element>();
  for (const element of root.querySelectorAll<HTMLElement>("[data-is]")) {
    if (shown.has(element) || element.closest(NOT_THERE) || element.dataset.is?.startsWith("field ")) continue;
    const around = element.parentElement?.closest("[data-is]");
    const box = boxOf(element);
    if ((around && known.has(around)) || isEmptyBox(box) || element.checkVisibility?.({ visibilityProperty: true }) === false) continue;
    // One that only its edge shows of is out of view too, and can be brought back.
    const view = viewOf(element);
    const [below, above] = [box.y + box.h - view.y - view.h, view.y - box.y];
    if (below <= 0 && above <= 0) continue;
    known.add(element);
    const read = readTagged(element, undefined, store);
    if (!read) continue;
    const { short, key, takes: _, ...said } = read;
    const state = [`out of view, further ${below > above ? "down" : "up"}`, said.state].filter(Boolean).join(", ");
    const thing: Thing = { name: names.of(key, short), ...said, state, press: "Brings it on the screen, and does nothing else. Then it can be used", box: rounded(box) };
    found.push({ key, box, element, thing, far: Math.max(below, above), act: () => element.scrollIntoView({ block: "center", behavior: "instant" }) });
  }
  // The nearest, and in the order of the page.
  const near = new Set(found.toSorted((one, other) => one.far - other.far).slice(0, MOST_AWAY));
  return found.filter((each) => near.has(each));
}

/** The part of the window in which it can show: all of it, or what a list around it leaves. */
function viewOf(element: HTMLElement): Box {
  const all = { x: 0, y: 0, w: window.innerWidth, h: window.innerHeight };
  const list = listOf(element);
  if (list === document.documentElement) return all;
  const { left, top, width, height } = list.getBoundingClientRect();
  return overlap({ x: left, y: top, w: width, h: height }, all);
}

/** The nearest thing around it that scrolls. */
function listOf(element: HTMLElement): HTMLElement {
  for (let at = element.parentElement; at; at = at.parentElement) if (at.scrollHeight > at.clientHeight + 1 && /auto|scroll/.test(getComputedStyle(at).overflowY)) return at;
  return document.documentElement;
}

/** Everything that means something and that the director can see now, in the order of the page. */
export function thingsOn(root: HTMLElement, store: Store, names: Names): Seen[] {
  const known = new Map<Element, Seen>();
  const keys = new Set<string>();
  for (const element of root.querySelectorAll<HTMLElement>(`[data-is], ${TEXT}, ${PRESSABLE}, ${STRIP}`)) {
    if (element.closest(NOT_THERE)) continue;
    const box = boxOf(element);
    if (!isSeen(element, box)) continue;
    const around = element.parentElement?.closest("[data-is]");
    const of = around ? known.get(around) : undefined;
    if (element.dataset.opens && of) {
      if (!isOff(element)) {
        of.press = element;
        of.thing.press = element.dataset.opens;
      }
      continue;
    }
    const read = element.dataset.is ? readTagged(element, of, store) : element.matches(STRIP) ? readTimeline(element, box) : element.matches(TEXT) ? readText(element) : readButton(element, of);
    if (!read) continue;
    const { short, key: same, ...said } = read;
    // Two buttons with the same words, or a scene that is on the wall and on the stage.
    let key = same;
    for (let count = 2; keys.has(key); count += 1) key = `${same} (${count})`;
    keys.add(key);
    const thing: Thing = { name: names.of(key, short), ...said, box: rounded(box), ...pressOf(element) };
    known.set(element, { thing, box, key, element, of });
  }
  return [...known.values()];
}

type Read = Facts & { key: string; id?: string; rev?: number; takes?: Thing["takes"]; press?: string } & Pick<Thing, "label">;

function readTagged(element: HTMLElement, of: Seen | undefined, store: Store): Read | undefined {
  const key = element.dataset.is ?? "";
  const [kind = "", id = "", ...rest] = key.split(" ");
  const part = rest.join(" ");
  if (kind === "field") return readField(element, id, part, of, store);
  const facts = factsOf(store, { kind: kind as Kind, id, part });
  if (!facts) return undefined;
  const state = [facts.state, element.dataset.stateWords, standing(element)].filter(Boolean).join(", ");
  const rev = revOf(store, id);
  const press = element.matches(PRESSABLE) && !isOff(element) ? pressWords(element, facts.label ?? "") : undefined;
  return { ...facts, key, id, ...(press && { press }), ...(state && { state }), ...(rev !== undefined && { rev }), ...(kind === "place" && { takes: "pictures" as const }) };
}

/** The id says enough: no two things in the studio have the same. */
const revOf = (store: Store, id: string): number | undefined => (["scene", "beat", "shot", "take", "character", "set", "project", "brand", "campaign", "cut", "asset", "note"] as const).map((kind) => store.get(kind, id)?.rev).find((rev) => rev !== undefined);

/** A text of the director's. What is in it on the screen counts, also when it isn't saved yet. */
function readField(element: HTMLElement, id: string, part: string, of: Seen | undefined, store: Store): Read | undefined {
  const input = element.querySelector<HTMLTextAreaElement>("textarea");
  if (!input) return undefined;
  const [, field = part] = part.split(".");
  // A line has all of itself in its label, and most others their title or their name.
  if (of?.thing.id === id && (of.thing.is === "line" || field === "title" || field === "name")) return undefined;
  const rev = revOf(store, id);
  return { short: slug(field), key: `field ${id} ${part}`, is: `field ${field}`, id, ...(rev !== undefined && { rev }), ...written(input) };
}

function readText(element: HTMLElement): Read | undefined {
  // The field around it has said it.
  if (element.closest("[data-is^='field ']")) return undefined;
  const label = labelOf(element);
  return { short: slug(label) || "text", key: `text ${label}`, is: "field", ...written(element as HTMLTextAreaElement) };
}

/** What a field is called, what is in it, and whether he may write there. */
function written(input: HTMLTextAreaElement | HTMLInputElement): Pick<Read, "label" | "state" | "takes"> {
  const text = brief(input.value);
  return { label: `${labelOf(input)}: ${text ? `“${text}”` : "empty"}`, ...(input.readOnly || input.disabled ? { state: "can’t be changed now" } : { takes: "text" as const }) };
}

function readButton(element: HTMLElement, of: Seen | undefined): Read | undefined {
  const label = brief(labelOf(element), 90);
  if (!label || element.closest("[aria-hidden=true]")) return undefined;
  const state = standing(element);
  const can = !isOff(element);
  return { short: [of?.thing.name, slug(label)].filter(Boolean).join("-"), key: `button ${of?.key ?? ""} ${label}`, is: element.matches("a[href]") ? "link" : "button", label, ...(state && { state }), ...(can && { press: pressWords(element, label) }) };
}

/** What a press does, where the page hasn't said it in a sentence of its own. */
function pressWords(element: HTMLElement, label: string): string {
  if (element.matches("a[href]")) return `Goes to ${element.getAttribute("href")}`;
  if (element.hasAttribute("aria-haspopup")) return `Opens the menu “${label}”`;
  if (element.matches("[role=switch], [role=checkbox], [type=checkbox]")) return `Turns “${label}” on or off`;
  return label;
}

const isOff = (element: HTMLElement): boolean => (element as HTMLButtonElement).disabled === true || element.getAttribute("aria-disabled") === "true";

/** The page's own words for a press go before the label's. */
function pressOf(element: HTMLElement): Pick<Thing, "press" | "centicredits" | "unit" | "isFinal"> {
  const { press, cost, costUnit, final } = element.dataset;
  if (!press || isOff(element)) return {};
  return { press, ...(cost && cost !== "unknown" && { centicredits: Number(cost), ...(costUnit === "usd" && { unit: costUnit }) }), ...(final !== undefined && { isFinal: true }) };
}

function readTimeline(element: HTMLElement, box: Box): Read | undefined {
  const shown = stripOf(element)?.shown;
  if (!shown) return undefined;
  const { film, toFrame } = shown;
  const [from, to] = [Math.max(0, toFrame(0)), Math.min(film.frames, toFrame(box.w))];
  return { short: "timeline", key: `timeline ${film.id}`, is: "timeline", id: film.id, label: `${film.scenes.length} scenes with their sound, ${secondsAt(film.frames, film.fps)} s in all`, time: { from: secondsAt(from, film.fps), to: secondsAt(to, film.fps) } };
}

/** What can be done here without a button on the screen, as Cmd+K has it. */
export function commandsAsThings(seen: readonly Seen[], names: Names): Seen[] {
  const labels = new Set(seen.flatMap(({ thing }) => (thing.press ? [thing.label] : [])));
  const nowhere = { x: 0, y: 0, w: 0, h: 0 };
  const known = new Map(commandsNow().filter(({ keyOnly, id }) => !keyOnly && id !== "splicey").map((each) => [each.id, each]));
  return [...known.values()].filter(({ title }) => !labels.has(title.replace(/^Go to /, ""))).map(({ id, title, spends }) => ({
    key: `command ${id}`, box: nowhere, thing: { name: names.of(`command ${id}`, `do-${slug(title)}`), is: "command", label: title, press: spends ? `${title}. It costs money` : title, box: rounded(nowhere) },
  }));
}

const rounded = ({ x, y, w, h }: Box): Thing["box"] => [Math.round(x), Math.round(y), Math.round(w), Math.round(h)];

function labelOf(element: Element): string {
  const by = element.getAttribute("aria-labelledby")?.split(" ").map((id) => document.getElementById(id)?.textContent ?? "").join(" ");
  const own = element.getAttribute("aria-label") ?? by ?? (element as HTMLInputElement).labels?.[0]?.textContent ?? wordsIn(element);
  return own.replace(/\s+/g, " ").trim();
}

/** Its words without what is nobody's to read, such as a key. */
function wordsIn(element: Element): string {
  if (element.getAttribute("aria-hidden") === "true" || element.matches("svg, kbd, .key-hint, script, style")) return "";
  return [...element.childNodes].map((node) => (node instanceof Element ? wordsIn(node) : (node.textContent ?? "")).trim()).filter(Boolean).join(" ");
}

/** How it stands, as the page shows it. */
function standing(element: HTMLElement): string {
  const { selected, chosen, current } = element.dataset;
  const is = (name: string) => element.getAttribute(name) === "true";
  return [
    (selected !== undefined || chosen !== undefined) && "chosen",
    (current !== undefined || (element.hasAttribute("aria-current") && !is("aria-hidden"))) && "where they are",
    (is("aria-pressed") || is("aria-checked") || is("aria-selected") || (element as HTMLInputElement).checked === true) && "on",
    is("aria-expanded") && "open",
    isOff(element) && "can’t be pressed now",
  ].filter(Boolean).join(", ");
}

/** In pixels of the window. One that only holds others is as large as they are. */
function boxOf(element: Element): Box {
  const { left: x, top: y, width: w, height: h } = element.getBoundingClientRect();
  if (w > 0 && h > 0) return { x, y, w, h };
  return [...element.children].map(boxOf).filter((box) => !isEmptyBox(box)).reduce<Box>((all, box) => {
    if (isEmptyBox(all)) return box;
    const [left, top] = [Math.min(all.x, box.x), Math.min(all.y, box.y)];
    return { x: left, y: top, w: Math.max(all.x + all.w, box.x + box.w) - left, h: Math.max(all.y + all.h, box.y + box.h) - top };
  }, { x, y, w: 0, h: 0 });
}

const PLACES = [[0.5, 0.5], [0.1, 0.15], [0.9, 0.85]] as const;

/** With less than this of it on the screen, nobody can read it or press it. */
const EDGE_PX = 10;

/** Whether any of it shows. What is scrolled away is in the page and not on the screen. */
function isSeen(element: HTMLElement, box: Box): boolean {
  const shown = overlap(box, viewOf(element));
  if (isEmptyBox(shown) || shown.h < Math.min(EDGE_PX, box.h / 2)) return false;
  if (element.checkVisibility?.({ visibilityProperty: true }) === false) return false;
  if (!document.elementsFromPoint || getComputedStyle(element).pointerEvents === "none") return true;
  return PLACES.some(([x, y]) => document.elementsFromPoint(shown.x + shown.w * x, shown.y + shown.h * y).some((each) => element.contains(each)));
}
