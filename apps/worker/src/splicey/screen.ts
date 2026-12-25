import { money } from "../../../web/src/protocol/credits.ts";
import type { Marked, ScreenMap, Thing, UiControl } from "../../../web/src/protocol/splicey.ts";
import type { Names } from "./names.ts";

const clock = (seconds: number): string => `${Math.floor(seconds / 60)}:${(seconds % 60).toFixed(1).padStart(4, "0")}`;
const span = ({ from, to }: { from: number; to: number }): string => `${clock(from)} to ${clock(to)}`;

/** What is on the director's screen in words, and which thing each name in them means. */
export class Screen {
  readonly map: ScreenMap;
  private readonly names: Names;
  /** What each thing is called in the words, by the page's own name for it. */
  private readonly called: ReadonlyMap<string, string>;

  constructor(map: ScreenMap, names: Names) {
    this.map = map;
    this.names = names;
    this.called = new Map(map.things.map((one) => [one.name, this.nameFor(one)]));
  }

  /** The thing with this name, however the model wrote it. */
  find(name: string): Thing | undefined {
    const plain = name.trim().replace(/^\[|\]$/g, "");
    const id = this.names.idOf(plain);
    return this.map.things.find((one) => this.called.get(one.name) === plain) ?? this.map.things.find((one) => (id === undefined ? one.id === plain || one.name === plain : one.id === id));
  }

  describe(marks: readonly Marked[] = []): string {
    const { page, title, size, focus, at, things } = this.map;
    const refer = (name: string): string => `[${this.called.get(name) ?? name}]`;
    return [
      "# On the director's screen now", "",
      `Page ${this.names.short(page)}: ${this.names.short(title)}`,
      `The window is ${size.join(" x ")}. Each thing is [its name] what it is · where it is (x,y,w,h). They don't see the names, so when you talk to them, call a line by who says it or by its first words.`,
      ...(marks.length > 0 ? ["", "They drew on it:", ...marks.map(({ mark, shape, on }) => `- Mark ${mark}, ${SHAPES[shape]}${on.length === 0 ? " an empty spot" : ` ${on.map((one) => `${refer(one.name)}${one.time ? ` from ${span(one.time)}` : ""}${one.part ? `, ${one.part}` : ""}`).join("; also ")}`}`)] : []),
      ...(focus ? ["", `In focus: ${refer(focus)}`] : []),
      ...(at === undefined ? [] : ["", `The film stands at ${clock(at)}`]),
      "", "In view:", ...things.map((one) => this.line(one)),
    ].join("\n");
  }

  /**
   * Its short name when it is the only thing here with that id. Then both words mean the same. The page has names like
   * `line16` too, and by now that may be another line than the short name means.
   */
  private nameFor({ name, id }: Thing): string {
    if (id !== undefined && this.map.things.filter((one) => one.id === id).length === 1) return this.names.of(id);
    const other = this.names.idOf(name);
    return other === undefined || other === id ? name : `${name}-here`;
  }

  private line(one: Thing): string {
    const name = this.called.get(one.name) ?? one.name;
    const known = one.id === undefined ? undefined : this.names.of(one.id);
    return `[${name}] ${[
      `${one.is}${known && known !== name ? ` of ${known}` : ""}`, one.label && `“${this.names.short(one.label)}”`, one.state,
      one.time && span(one.time), one.assetId && `picture ${this.names.of(one.assetId)}`,
      one.press && `press: ${one.press}`, one.centicredits !== undefined && `costs ${money(one.unit ?? "credits", one.centicredits)}`, one.takes && `takes ${one.takes}`, one.isFinal && "only the director presses this",
      one.box.map(Math.round).join(","),
    ].filter(Boolean).join(" · ")}`;
  }
}

const SHAPES = { circle: "a circle around", arrow: "an arrow:", scribble: "a scribble over" } as const;

/** The pictures he put with what he said, and which of them came through. */
export function brought(all: readonly { id: string; isSeen: boolean }[], names: Names): string {
  const seen = all.filter(({ isSeen }) => isSeen).map(({ id }) => names.of(id));
  const unseen = all.filter(({ isSeen }) => !isSeen).map(({ id }) => names.of(id));
  return [
    seen.length > 0 && `They put ${seen.length === 1 ? "a picture" : `${seen.length} pictures`} with it, and you see ${seen.length === 1 ? "it" : "them"} here: ${seen.join(", ")}`,
    unseen.length > 0 && `They put ${unseen.join(", ")} with it, and you can't see that: it is blocked, private or can't be opened. Say so when it matters.`,
  ].filter(Boolean).join("\n");
}

/** The page's controls, one on each line, with what `act` can do. */
export function controlsInWords(controls: readonly UiControl[], hasMore = false): string {
  const lines = controls.map((one) => `[${one.ref}] ${[
    one.is, one.label && `“${one.label}”`, one.around && `in ${one.around}`,
    one.value !== undefined && `now ${JSON.stringify(one.value)}`,
    one.min !== undefined && one.max !== undefined && `from ${one.min} to ${one.max}${one.step === undefined ? "" : ` in steps of ${one.step}`}`,
    one.items && `can be ${one.items.map(({ value, label }) => (value === label ? JSON.stringify(value) : `${JSON.stringify(value)} (${label})`)).join(", ")}`,
    one.text && `says “${one.text}”`, one.buttons && `buttons: ${one.buttons.map((each) => `“${each}”`).join(", ")}`,
    one.isOff && "off now", one.onlyDirector !== undefined && `not with act: ${one.onlyDirector}`, one.actions.length > 0 && `act: ${one.actions.join(", ")}`,
  ].filter(Boolean).join(" · ")}`);
  return [...lines, ...(hasMore ? ["The page has more than these."] : [])].join("\n");
}
