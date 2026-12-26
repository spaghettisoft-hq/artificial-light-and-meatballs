import type { Cut } from "../edit/shots";

export type Shape = "16:9" | "9:16" | "1:1";
/** What makes a cut a version of another: its length, or its shape. */
export type Variant = { seconds: number } | { shape: Shape };

type Size = { width: number; height: number };
type Cuts = readonly Cut[];

const RATIOS: Record<Shape, readonly [across: number, down: number]> = { "16:9": [16, 9], "9:16": [9, 16], "1:1": [1, 1] };

/** Where each shape is watched. */
export const PLATFORMS: Record<Shape, string> = { "16:9": "YouTube", "9:16": "Shorts / TikTok / Reels", "1:1": "Square" };
/** "YouTube 16:9". */
export const platformLabel = (shape: Shape): string => `${PLATFORMS[shape]} ${shape}`;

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

/** A part of the film that goes out by itself. Everything else in a family tells the whole of it. */
export const isShort = ({ data }: Cut): boolean => data.clip !== undefined;

/** The cut a Short was taken from, past its own earlier versions. Nobody knows once that is gone. */
function takenFrom(short: Cut, cuts: Cuts): string | undefined {
  const parent = cuts.find(({ id }) => id === short.data.parentId);
  return parent && isShort(parent) ? takenFrom(parent, cuts) : parent?.id;
}

/** Whether both show the same part: the whole film, or the same frames of the same cut. */
function isSamePart(a: Cut, b: Cut, cuts: Cuts): boolean {
  const [one, other] = [a.data.clip, b.data.clip];
  if (!one || !other) return one === other;
  if (one.fromFrame !== other.fromFrame || one.toFrame !== other.toFrame) return false;
  const [from, to] = [takenFrom(a, cuts), takenFrom(b, cuts)];
  return from === undefined || to === undefined || from === to;
}

/** Whether both are the same part of the film at the same length, in whatever shape. */
export const isSameLength = (a: Cut, b: Cut, cuts: Cuts): boolean => a.data.targetFrames === b.data.targetFrames && isSamePart(a, b, cuts);

/** What a version is, apart from its name: which part, how long it should be, and its shape. */
const isLike = (a: Cut, b: Cut, cuts: Cuts): boolean => shapeWord(a.data.format) === shapeWord(b.data.format) && isSameLength(a, b, cuts);

/** Whether a version has another shape than its film. */
export const isReshaped = (version: Cut, film: Cut): boolean => shapeWord(version.data.format) !== shapeWord(film.data.format);

/** The Short that he already took from these frames of this cut. A second one would hide it, and what he did to it since. */
export const shortOf = (cut: Cut, { fromFrame, toFrame }: NonNullable<Cut["data"]["clip"]>, cuts: Cuts): Cut | undefined =>
  familyOf(cut, cuts).find((each) => each.data.clip?.fromFrame === fromFrame && each.data.clip.toFrame === toFrame && shapeOf(each.data.format) === "9:16" && takenFrom(each, cuts) === cut.id);

const goesOn = (each: Cut, parent: Cut): boolean => each.data.sections.some(({ id }) => parent.data.sections.some((section) => section.id === id));

/**
 * The cut that this one goes on in, when it was approved and edited since `known` was all there was. Otherwise it
 * is still the same one, and nothing once it is gone.
 */
export function latestOf(id: string, known: ReadonlySet<string>, cuts: Cuts): Cut | undefined {
  const was = cuts.find((each) => each.id === id);
  if (was?.data.status !== "approved") return was;
  const next = cuts
    .filter((each) => !known.has(each.id) && each.data.parentId === id && isSameKind(each, was, cuts) && goesOn(each, was))
    .reduce<Cut | undefined>((newest, each) => (newest && newest.data.number > each.data.number ? newest : each), undefined);
  return next ? latestOf(next.id, known, cuts) : was;
}

/**
 * The film and the later edits of it, such as those after it was approved or by the crew. The newest comes
 * last. A later edit still has shots of the one before. Another cut of the same material has none.
 */
export function editionsOf(cut: Cut, cuts: Cuts): Cut[] {
  const film = cut.data.versionOf ? cuts.find(({ id }) => id === cut.data.versionOf) : cut;
  if (!film) return [];
  const firstOf = (each: Cut): string => {
    const parent = cuts.find(({ id, data }) => id === each.data.parentId && !data.versionOf);
    return parent && goesOn(each, parent) ? firstOf(parent) : each.id;
  };
  const first = firstOf(film);
  return cuts.filter((each) => !each.data.versionOf && firstOf(each) === first).toSorted((a, b) => a.data.number - b.data.number);
}

/**
 * A film with all its lengths and shapes, the newest of each. The film comes first, then its shapes, then the
 * shorter ones, and then its Shorts in the order they come in the film. The film is the edit he is on, and
 * seen from a version it is the newest.
 */
export function familyOf(cut: Cut, cuts: Cuts): Cut[] {
  const editions = editionsOf(cut, cuts);
  const film = cut.data.versionOf ? editions.at(-1) : cut;
  if (!film) return [cut];
  const versions: Cut[] = [];
  const all = cuts.filter(({ data }) => editions.some(({ id }) => id === data.versionOf));
  for (const each of all.toSorted((a, b) => b.data.number - a.data.number)) if (!versions.some((known) => isLike(known, each, cuts))) versions.push(each);
  const lengthOf = ({ data }: Cut) => data.targetFrames ?? Number.POSITIVE_INFINITY;
  const whole = versions.filter((each) => !isShort(each)).sort((a, b) => (lengthOf(a) === lengthOf(b) ? a.data.number - b.data.number : lengthOf(b) - lengthOf(a)));
  const placeOf = ({ data: { clip } }: Cut) => clip ?? { fromFrame: 0, toFrame: 0 };
  const shorts = versions.filter(isShort).sort((a, b) => placeOf(a).fromFrame - placeOf(b).fromFrame || placeOf(a).toFrame - placeOf(b).toFrame || a.data.number - b.data.number);
  return [film, ...whole, ...shorts];
}

/**
 * Whether these two are the same thing to him: the film itself, the same length and shape of it, or the same
 * Short. With all the cuts, it tells the same frames of two different cuts apart.
 */
export const isSameKind = (a: Cut, b: Cut, cuts: Cuts = []): boolean => a.id === b.id || ((a.data.versionOf === undefined) === (b.data.versionOf === undefined) && (a.data.versionOf === undefined || isLike(a, b, cuts)));

/**
 * What a variant would be made from, or nothing when the film has it already. A 30 comes from the whole
 * film and not from the 60, and a 1:1 not from the 9:16, unless there is nothing better. A Short has shapes of
 * its own, and they neither stand for the film's nor the other way round. Its length is the part it shows. Each
 * comes from the one he is on, because another shape of it may not have what he did since.
 */
export function sourceFor(cut: Cut, variant: Variant, cuts: Cuts): Cut | undefined {
  const family = familyOf(cut, cuts).filter((each) => isSamePart(each, cut, cuts));
  const { targetFrames, format } = cut.data;
  if ("seconds" in variant) {
    if (isShort(cut)) return undefined;
    const frames = variant.seconds * format.fps;
    const own = family.filter(({ data }) => shapeWord(data.format) === shapeWord(format));
    return own.some(({ data }) => data.targetFrames === frames) ? undefined : (own.find(({ data }) => data.targetFrames === undefined) ?? cut);
  }
  const own = family.filter(({ data }) => data.targetFrames === targetFrames);
  return own.some(({ data }) => shapeOf(data.format) === variant.shape) ? undefined : isShort(cut) ? cut : (own[0] ?? cut);
}

export const cutName = (number: number): string => `Cut ${String(number).padStart(2, "0")}`;

/** What a version's first name says after the film's: ", 60 seconds, 9:16". */
function ending(film: Cut, { targetFrames, format }: Pick<Cut["data"], "targetFrames" | "format">): string {
  const shape = shapeWord(format);
  return `${targetFrames ? `, ${Math.round(targetFrames / format.fps)} seconds` : ""}${shape === shapeWord(film.data.format) ? "" : `, ${shape}`}`;
}

/**
 * "Cut 09, 60 seconds, 9:16". Only what to call it at first. What it is stands in its own fields. A Short may be
 * made from another shape of itself, and says only its own.
 */
export const versionName = (film: Cut, version: Pick<Cut["data"], "targetFrames" | "format">): string =>
  (isShort(film) ? film.data.name.replace(/(?:, \d+:\d+)+$/u, "") : film.data.name) + ending(film, version);

/** The name over the room. The row under it says which version it is, so only a name that he gave says more. */
export function headingOf(cut: Cut, cuts: Cuts): string {
  if (isShort(cut)) return cut.data.name;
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

/** "Short 3". One that was taken away leaves its number to nobody while there is a later one. */
export const nextShortName = (cuts: Cuts): string => `Short ${Math.max(0, ...cuts.filter(isShort).map(({ data }) => Number(/^Short (\d+)/u.exec(data.name)?.[1] ?? 0))) + 1}`;

/** Minutes and seconds, as a length reads everywhere. The worker reads this file too, so nothing from the page comes in. */
const clock = (frames: number, fps: number): string => {
  const seconds = Math.floor(frames / Math.max(1, Math.round(fps)));
  return `${Math.floor(seconds / 60)}:${String(seconds % 60).padStart(2, "0")}`;
};

/** "16:9" for the film, "9:16", "30s" and "30s 9:16" for what was made of it, and "Short 0:04–0:16" for a part of it. */
export function labelOf(cut: Cut, film: Cut): string {
  const seconds = secondsOf(cut);
  const shape = shapeWord(cut.data.format);
  const { clip, format } = cut.data;
  if (clip) return `Short ${clock(clip.fromFrame, format.fps)}–${clock(clip.toFrame, format.fps)}${shape === "9:16" ? "" : ` ${shape}`}`;
  if (!seconds) return shape;
  return shape === shapeWord(film.data.format) ? `${seconds}s` : `${seconds}s ${shape}`;
}
