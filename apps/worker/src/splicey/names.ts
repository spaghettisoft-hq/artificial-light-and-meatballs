import type { Kind } from "../../../web/src/protocol/index.ts";

const ID = /[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}/g;
/** What a short name begins with. */
const WORDS: Partial<Record<Kind, string>> = { beat: "line", asset: "pic", character: "person", project: "film", set: "place", brand: "kit" };

/**
 * Short names for everything with an id, such as `line16`. A model copies a long id wrong now and then, and it takes
 * longer to write. They stay the same for as long as the conversation is open.
 */
export class Names {
  private readonly names = new Map<string, string>();
  private readonly ids = new Map<string, string>();
  private readonly counts = new Map<string, number>();
  private readonly kindOf: (id: string) => Kind | undefined;

  constructor(kindOf: (id: string) => Kind | undefined) {
    this.kindOf = kindOf;
  }

  /** `wanted` is a number that means something, such as a scene's place in its film. */
  of(id: string, wanted?: number): string {
    const known = this.names.get(id);
    if (known) return known;
    const kind = this.kindOf(id);
    const word = (kind && WORDS[kind]) ?? kind ?? "thing";
    let name = `${word}${wanted}`;
    if (wanted === undefined || this.ids.has(name)) {
      let count = this.counts.get(word) ?? 0;
      // Those with a number of their own come to be here too, in a film that is read later.
      const from = NUMBERED.has(word) ? 100 : 0;
      do name = `${word}${from + ++count}`; while (this.ids.has(name));
      this.counts.set(word, count);
    }
    this.names.set(id, name);
    this.ids.set(name, id);
    return name;
  }

  /** The id that a short name stands for. */
  idOf = (name: string): string | undefined => this.ids.get(name.trim().replace(/^\[|\]$/g, ""));

  /** Words for the model, with every id in them as its short name. */
  short = (text: string): string => text.replace(ID, (id) => this.of(id));

  /** What the model said, with ids again wherever a whole word is a short name. Its prose stays as it is. */
  long<T>(value: T): T {
    if (typeof value === "string") return (this.idOf(value) ?? value) as T;
    if (Array.isArray(value)) return value.map((one: unknown) => this.long(one)) as T;
    if (typeof value !== "object" || value === null) return value;
    return Object.fromEntries(Object.entries(value).map(([key, inside]) => [this.idOf(key) ?? key, this.long<unknown>(inside)])) as T;
  }
}

const NUMBERED = new Set(["scene", "line"]);
