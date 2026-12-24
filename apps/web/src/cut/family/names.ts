import type { Cut } from "../edit/shots";

export type Shape = "16:9" | "9:16" | "1:1";
/** What makes a cut a version of another: its length, or its shape. */
export type Variant = { seconds: number } | { shape: Shape };

type Size = { width: number; height: number };
type Cuts = readonly Cut[];

const RATIOS: Record<Shape, readonly [across: number, down: number]> = { "16:9": [16, 9], "9:16": [9, 16], "1:1": [1, 1] };

/** The same short side as the film it is made from, so nothing gets softer than it has to. */
export function sizeOf(shape: Shape, { width, height }: Size): Size {
  const [across, down] = RATIOS[shape];
  const scale = Math.min(width, height) / Math.min(across, down);
  const even = (side: number) => Math.round((side * scale) / 2) * 2;
  return { width: even(across), height: even(down) };
}

export const shapeOf = ({ width, height }: Size): Shape | undefined =>
  (Object.keys(RATIOS) as Shape[]).find((shape) => Math.abs(RATIOS[shape][0] / RATIOS[shape][1] - width / height) < 0.01);

const shapeWord = (size: Size): string => shapeOf(size) ?? `${size.width} × ${size.height}`;
const secondsOf = ({ data: { targetFrames, format } }: Cut): number | undefined => targetFrames && Math.round(targetFrames / format.fps);

/** What a version is, apart from its name: how long it should be, and its shape. */
const isLike = (a: Cut, b: Cut): boolean => a.data.targetFrames === b.data.targetFrames && shapeWord(a.data.format) === shapeWord(b.data.format);

/** Whether a version has another shape than its film. */
export const isReshaped = (version: Cut, film: Cut): boolean => shapeWord(version.data.format) !== shapeWord(film.data.format);

/**
 * The film and the later edits of it, such as those after it was approved or by the crew. The newest comes
 * last. A later edit still has shots of the one before. Another cut of the same material has none.
 */
export function editionsOf(cut: Cut, cuts: Cuts): Cut[] {
  const film = cut.data.versionOf ? cuts.find(({ id }) => id === cut.data.versionOf) : cut;
  if (!film) return [];
  const goesOn = (each: Cut, parent: Cut) => each.data.sections.some(({ id }) => parent.data.sections.some((section) => section.id === id));
  const firstOf = (each: Cut): string => {
    const parent = cuts.find(({ id, data }) => id === each.data.parentId && !data.versionOf);
    return parent && goesOn(each, parent) ? firstOf(parent) : each.id;
  };
  const first = firstOf(film);
  return cuts.filter((each) => !each.data.versionOf && firstOf(each) === first).toSorted((a, b) => a.data.number - b.data.number);
}

/**
 * A film with all its lengths and shapes, the newest of each. The film comes first, then its shapes, then the
 * shorter ones. The film is the edit he is on, and seen from a version it is the newest.
 */
export function familyOf(cut: Cut, cuts: Cuts): Cut[] {
  const editions = editionsOf(cut, cuts);
  const film = cut.data.versionOf ? editions.at(-1) : cut;
  if (!film) return [cut];
  const versions: Cut[] = [];
  const all = cuts.filter(({ data }) => editions.some(({ id }) => id === data.versionOf));
  for (const each of all.toSorted((a, b) => b.data.number - a.data.number)) if (!versions.some((known) => isLike(known, each))) versions.push(each);
  const lengthOf = ({ data }: Cut) => data.targetFrames ?? Number.POSITIVE_INFINITY;
  return [film, ...versions.sort((a, b) => (lengthOf(a) === lengthOf(b) ? a.data.number - b.data.number : lengthOf(b) - lengthOf(a)))];
}

/** Whether these two are the same thing to him: the film itself, or the same length and shape of it. */
export const isSameKind = (a: Cut, b: Cut): boolean => (a.data.versionOf === undefined) === (b.data.versionOf === undefined) && (a.data.versionOf === undefined || isLike(a, b));

/**
 * What a variant would be made from, or nothing when the film has it already. A 30 comes from the whole
 * film and not from the 60, and a 1:1 not from the 9:16, unless there is nothing better.
 */
export function sourceFor(cut: Cut, variant: Variant, cuts: Cuts): Cut | undefined {
  const family = familyOf(cut, cuts);
  const { targetFrames, format } = cut.data;
  if ("seconds" in variant) {
    const frames = variant.seconds * format.fps;
    const own = family.filter(({ data }) => shapeWord(data.format) === shapeWord(format));
    return own.some(({ data }) => data.targetFrames === frames) ? undefined : (own.find(({ data }) => data.targetFrames === undefined) ?? cut);
  }
  const own = family.filter(({ data }) => data.targetFrames === targetFrames);
  return own.some(({ data }) => shapeOf(data.format) === variant.shape) ? undefined : (own[0] ?? cut);
}

export const cutName = (number: number): string => `Cut ${String(number).padStart(2, "0")}`;

/** What a version's first name says after the film's: ", 60 seconds, 9:16". */
function ending(film: Cut, { targetFrames, format }: Pick<Cut["data"], "targetFrames" | "format">): string {
  const shape = shapeWord(format);
  return `${targetFrames ? `, ${Math.round(targetFrames / format.fps)} seconds` : ""}${shape === shapeWord(film.data.format) ? "" : `, ${shape}`}`;
}

/** "Cut 09, 60 seconds, 9:16". Only what to call it at first. What it is stands in its own fields. */
export const versionName = (film: Cut, version: Pick<Cut["data"], "targetFrames" | "format">): string => film.data.name + ending(film, version);

/** The name over the room. The row under it says which version it is, so only a name that he gave says more. */
export function headingOf(cut: Cut, cuts: Cuts): string {
  const film = cut.data.versionOf && editionsOf(cut, cuts).at(-1);
  const more = film ? ending(film, cut.data) : "";
  const { name } = cut.data;
  return more && name.endsWith(more) ? name.slice(0, -more.length) : name;
}

/** The next edit of an approved cut has the next number. A version that he gave a name of its own keeps it. */
export const nextName = ({ data: { name, versionOf } }: Cut, number: number): string => {
  if (!versionOf) return cutName(number);
  return name.replace(/^Cut \d+/u, cutName(number));
};

/** "16:9" for the film, "9:16", "30s" and "30s 9:16" for what was made of it. */
export function labelOf(cut: Cut, film: Cut): string {
  const seconds = secondsOf(cut);
  const shape = shapeWord(cut.data.format);
  if (!seconds) return shape;
  return shape === shapeWord(film.data.format) ? `${seconds}s` : `${seconds}s ${shape}`;
}
