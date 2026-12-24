import type { Mark, Point } from "../../cards/note";
import type { Film } from "../../film";
import { stripOf } from "../../player/strip/known";
import type { Marked } from "../../protocol/splicey";
import type { Store } from "../../store";
import { area, type Box, holds, overlap, share } from "./boxes";
import { factsOf, secondsAt } from "./facts";
import type { Seen } from "./look";
import type { Names } from "./names";

type On = Marked["on"][number];
type Window = { w: number; h: number };

/** This much of a thing under a mark, and it is what he means. */
const MOST_OF_IT = 0.6;
/** More things than this say nothing. */
const MOST = 8;

/** What each mark lies on, the likeliest first. Lines and scenes that only the timeline shows are added to `seen`. */
export function marksOn(marks: readonly Mark[], seen: Seen[], window: Window, store: Store, names: Names): Marked[] {
  return marks.map((mark, index) => {
    const { x, y, w, h } = mark.box;
    const box = { x: x * window.w, y: y * window.h, w: Math.max(1, w * window.w), h: Math.max(1, h * window.h) };
    const timeline = seen.find((each) => each.thing.is === "timeline" && holds(each.box, middleOf(box)));
    const on = timeline ? onTimeline(box, timeline, seen, store, names) : mark.shape === "arrow" ? alongArrow(mark, seen, window) : around(box, seen);
    return { mark: index + 1, shape: mark.shape, on };
  });
}

const middleOf = ({ x, y, w, h }: Box): [number, number] => [x + w / 2, y + h / 2];
const isWithin = (inner: Seen, outer: Seen): boolean => inner !== outer && inner.element !== undefined && outer.element?.contains(inner.element) === true;

/** What he circled: everything that is mostly in it, or else the smallest thing that he circled a part of. */
function around(box: Box, seen: readonly Seen[]): On[] {
  const real = seen.filter(({ thing }) => thing.is !== "command");
  const inside = real.filter((each) => share(each.box, box) >= MOST_OF_IT);
  // The whole of something counts, and not its parts one by one.
  const whole = inside.filter((each) => !inside.some((other) => isWithin(each, other)));
  const middle = middleOf(box);
  const near = (each: Seen) => Math.hypot(middleOf(each.box)[0] - middle[0], middleOf(each.box)[1] - middle[1]) - Math.sqrt(area(each.box)) / 2;
  const things = whole.toSorted((a, b) => near(a) - near(b)).slice(0, MOST).map(({ thing }): On => ({ name: thing.name }));
  // A button in a large picture is not what he circled when most of the ring is the picture.
  const covered = whole.reduce((sum, each) => sum + area(overlap(each.box, box)), 0) / area(box);
  const larger = smallestAt(middle, real.filter((each) => !inside.includes(each) && share(box, each.box) > 0.4));
  if (!larger) return things;
  const part: On = { name: larger.thing.name, part: partOf(box, larger.box) };
  return covered > 0.25 ? [...things, part].slice(0, MOST) : [part, ...things].slice(0, MOST);
}

/** The tip is what he means, and the start what goes there. */
function alongArrow({ points, box }: Mark, seen: readonly Seen[], window: Window): On[] {
  const at = ([x, y]: Point): [number, number] => [x * window.w, y * window.h];
  const [tip, start] = [at([box.x + box.w / 2, box.y + box.h / 2]), points[0] && at(points[0])];
  const real = seen.filter(({ thing }) => thing.is !== "command");
  const [to, from] = [smallestAt(tip, real), start && smallestAt(start, real)];
  const spot = (each: Seen, [x, y]: [number, number], words: string): On => ({ name: each.thing.name, part: `${words} ${partOf({ x, y, w: 1, h: 1 }, each.box)}` });
  return [...(to ? [spot(to, tip, "it points to")] : []), ...(from && start && from !== to ? [spot(from, start, "it begins at")] : [])];
}

const smallestAt = (point: [number, number], seen: readonly Seen[]): Seen | undefined => seen.filter((each) => holds(each.box, point)).toSorted((a, b) => area(a.box) - area(b.box))[0];

/** Where on it, in words: "the upper left of it". */
function partOf(mark: Box, thing: Box): string {
  const [x, y] = middleOf(mark);
  const [across, down] = [(x - thing.x) / thing.w, (y - thing.y) / thing.h];
  const side = (at: number, low: string, high: string) => (at < 0.36 ? low : at > 0.64 ? high : "");
  const words = [side(down, "upper", "lower"), side(across, "left", "right")].filter(Boolean);
  return words.length === 0 ? "the middle of it" : `the ${words.length === 1 && words[0] !== "left" && words[0] !== "right" ? `${words[0]} part` : words.join(" ")} of it`;
}

/** Which seconds he circled, and the lines and the scenes that play there. */
function onTimeline(box: Box, timeline: Seen, seen: Seen[], store: Store, names: Names): On[] {
  const shown = timeline.element && stripOf(timeline.element)?.shown;
  if (!shown) return [{ name: timeline.thing.name }];
  const { film, toFrame } = shown;
  const [from, to] = [Math.max(0, toFrame(box.x - timeline.box.x)), Math.min(film.frames, toFrame(box.x + box.w - timeline.box.x))];
  const time = (start: number, end: number) => ({ from: secondsAt(start, film.fps), to: secondsAt(end, film.fps) });
  const add = (kind: "line" | "scene", span: { id: string; at: number; frames: number }): string | undefined => {
    const key = `${kind} ${span.id}`;
    const known = seen.find((each) => each.key === key);
    if (known) return known.thing.name;
    const facts = factsOf(store, { kind, id: span.id, part: "" });
    if (!facts) return undefined;
    const { short, ...rest } = facts;
    const left = timeline.box.x + (span.at - toFrame(0)) * (timeline.box.w / Math.max(1, toFrame(timeline.box.w) - toFrame(0)));
    const width = span.frames * (timeline.box.w / Math.max(1, toFrame(timeline.box.w) - toFrame(0)));
    const place = overlap({ x: left, y: timeline.box.y, w: width, h: timeline.box.h }, timeline.box);
    const entity = store.get(kind === "line" ? "beat" : "scene", span.id);
    const thing = { ...rest, name: names.of(key, short), id: span.id, ...(entity && { rev: entity.rev }), box: [Math.round(place.x), Math.round(place.y), Math.round(place.w), Math.round(place.h)] as [number, number, number, number] };
    seen.push({ thing, box: place, key });
    return thing.name;
  };
  const lines = under(film.beats, from, to, 0.5).map((span) => ({ name: add("line", span), time: time(Math.max(from, span.at), Math.min(to, span.at + span.frames)) }));
  const scenes = under(film.scenes, from, to, 0).map((span) => ({ name: add("scene", span), part: partOfSpan(film, span, from, to), time: time(Math.max(from, span.at), Math.min(to, span.at + span.frames)) }));
  const named = [...lines, ...scenes].flatMap(({ name, ...rest }) => (name ? [{ name, ...rest }] : []));
  return [{ name: timeline.thing.name, time: time(from, to) }, ...named];
}

type Spanned = { id: string; at: number; frames: number };

/** Those that play between two frames, the one in the middle first. One counts when at least this much of it is there, or it is all there is. */
function under<S extends Spanned>(spans: readonly S[], from: number, to: number, least: number): S[] {
  const there = ({ at, frames }: S) => Math.max(0, Math.min(to, at + frames) - Math.max(from, at));
  const middle = (from + to) / 2;
  const off = ({ at, frames }: S) => Math.max(at - middle, middle - at - frames, 0);
  const any = spans.filter((span) => there(span) > 0);
  const enough = any.filter((span) => there(span) >= least * span.frames);
  return (enough.length > 0 ? enough : any).toSorted((a, b) => off(a) - off(b));
}

/** "the last 17 s of it" */
function partOfSpan({ fps }: Film, { at, frames }: Spanned, from: number, to: number): string {
  const [first, last] = [Math.max(from, at), Math.min(to, at + frames)];
  const seconds = Math.max(0.1, secondsAt(last - first, fps));
  if (last - first >= frames * 0.95) return "all of it";
  return first <= at ? `the first ${seconds} s of it` : last >= at + frames ? `the last ${seconds} s of it` : `${seconds} s in the middle of it`;
}
