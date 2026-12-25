import type { Mark } from "../../cards/note";
import type { Marked, ScreenMap, Thing } from "../../protocol/splicey";
import { here } from "../../shell/router";
import { stripOf } from "../../player/strip/known";
import type { Store } from "../../store";
import { inFront } from "../front";
import { isPrivate } from "../private";
import { secondsAt } from "./facts";
import { commandsAsThings, type Seen, thingsAway, thingsOn } from "./look";
import { Names } from "./names";
import { titleOf } from "./title";
import { marksOn } from "./under";

/** What the server takes. */
const MOST_THINGS = 200;
const MOST_BYTES = 60_000;

export type Look = { map: ScreenMap; marks: Marked[]; /** The things themselves, by name, to press them or to light them up. */ seen: ReadonlyMap<string, Seen>; };

const names = new Names();

/** What is on the director's screen now, what his marks lie on, and what can be done. One function for all of it, and it changes nothing. */
export function lookAround(store: Store, marks: readonly Mark[] = []): Look {
  const place = here();
  const root = inFront();
  const isHidden = (one: Seen | undefined): boolean => one !== undefined && (isPrivate(store, one.thing.id) || isPrivate(store, one.thing.assetId) || isHidden(one.of));
  // The studio refuses all of a screen with something private on it. Where that is only one of many, he gets the others.
  const seen = thingsOn(root, store, names).filter((one) => !isHidden(one));
  const [w, h] = [window.innerWidth, window.innerHeight];
  const marked = marksOn(marks, seen, { w, h }, store, names);
  // Behind an open sheet nothing can be reached.
  const shown = new Set(seen.flatMap(({ element }) => element ?? []));
  // One that is in two lists has been seen in the other.
  const there = new Set(seen.map(({ thing }) => thing.name));
  const page = [...seen, ...thingsAway(root, store, names, shown).filter((one) => !there.has(one.thing.name) && !isHidden(one))];
  const all = root instanceof HTMLDialogElement ? page : [...page, ...commandsAsThings(seen, names)];
  const meant = new Set(marked.flatMap(({ on }) => on.map(({ name }) => name)));
  const kept = fitting(all, meant);
  const focus = seen.findLast(({ element }) => element?.contains(document.activeElement) === true)?.thing.name;
  const strip = seen.map(({ element }) => element && stripOf(element)?.shown).find(Boolean);
  return {
    map: {
      page: location.pathname + location.search,
      title: titleOf(store, place),
      ...(place.kind === "project" && { projectId: place.id }),
      size: [w, h],
      ...(focus && kept.some(({ thing }) => thing.name === focus) && { focus }),
      ...(strip && { at: secondsAt(strip.frame, strip.film.fps) }),
      things: kept.map(({ thing }) => thing),
    },
    marks: marked,
    seen: new Map(kept.map((each) => [each.thing.name, each])),
  };
}

/** The same, or nothing when a page turns out to be unreadable. Then he goes on without it. */
export function tryLook(store: Store, marks: readonly Mark[] = []): Look | undefined {
  try {
    return lookAround(store, marks);
  } catch (error) {
    console.error(error);
    return undefined;
  }
}

/** Commands go first, then what is out of view, then buttons inside something, then the last of everything else. What he marked always stays. */
function fitting(all: readonly Seen[], meant: ReadonlySet<string>): Seen[] {
  const worth = ({ thing, of, act }: Seen) => (meant.has(thing.name) ? 0 : thing.is === "command" ? 4 : act ? 3 : thing.id === undefined && of ? 2 : 1);
  const kept = new Set<Seen>();
  let bytes = 0;
  for (const each of all.map((one, index) => ({ one, index })).toSorted((a, b) => worth(a.one) - worth(b.one) || a.index - b.index).map(({ one }) => one)) {
    bytes += sizeOf(each.thing);
    if (kept.size >= MOST_THINGS || bytes > MOST_BYTES) break;
    kept.add(each);
  }
  return all.filter((each) => kept.has(each));
}

const encoder = new TextEncoder();
const sizeOf = (thing: Thing): number => encoder.encode(JSON.stringify(thing)).length + 1;
