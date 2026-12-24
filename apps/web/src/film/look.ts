import { luminance, readHex } from "../brands/ink";
import type { Kit } from "../kit/kit-of";
import type { EntityIndex } from "./index-entities";
import { cueOf } from "./timing";
import type { AssetData, EntityOf } from "./types";

/*
 * How a brand sets its words. A kit lists its faces in order, and the rule is the same for every brand:
 * the first is for headlines, the second for small print, and the last for what one reads, such as a
 * line, a caption or a paragraph. A face whose file isn't here is left out, and ALM's own does its work.
 */

/** A typeface by its name, with its file unless ALM brings it. */
export type Face = { family: string; assetId?: string | undefined };
/** What the words of a film look like. Whatever is absent is ALM's own. */
export type FilmLook = { [F in "head" | "small" | "read"]?: Face | undefined } & { [C in "ground" | "ink" | "accent"]?: string | undefined };

export const FACES = ["head", "small", "read"] as const;

/** These come with ALM, in the app and in the renderer. */
const OWN = ["Bebas Neue", "Hubot Sans", "Mona Sans", "JetBrains Mono"];
export const plain = (name: string): string => name.toLowerCase().replace(/[^a-z0-9]/g, "");
const isFont = ({ mime, name }: AssetData): boolean => mime.startsWith("font/") || /\.(ttf|otf|woff2?)$/i.test(name);

/** The best file for a face: one he may use, in an even weight, with the most letters in it. */
function fileFor(family: string, assets: readonly EntityOf<"asset">[]): string | undefined {
  const rank = ({ data }: EntityOf<"asset">): number[] => {
    const rest = plain(data.name.replace(/\.\w+$/, "")).slice(plain(family).length);
    return [data.rights === "cleared" ? 0 : 1, /italic|oblique/.test(rest) ? 1 : 0, rest === "" || /^(regular|medium|book|variable|vf)/.test(rest) ? 0 : 1, -data.bytes];
  };
  return assets
    .filter(({ data }) => isFont(data) && data.rights !== "blocked" && plain(data.name).startsWith(plain(family)))
    .sort((a, b) => rank(a).map((each, at) => each - (rank(b)[at] ?? 0)).find((each) => each !== 0) ?? 0)[0]?.id;
}

function contrast(one: string, other: string): number {
  const [a, b] = [luminance(one), luminance(other)];
  return (Math.max(a, b) + 0.05) / (Math.min(a, b) + 0.05);
}

/** What small letters need. */
const READS = 4.5;
const vividness = (hex: string): number => {
  const value = Number.parseInt(hex.slice(1), 16);
  const parts = [value >> 16, (value >> 8) & 255, value & 255];
  return Math.max(...parts) - Math.min(...parts);
};

/**
 * A ground, an ink and one more color. A kit can name them: paper or ground, ink or text, signal or accent.
 * Otherwise the first dark color it lists is the ground and the first light one the ink, because a kit
 * lists its colors by importance. Whatever can't be read on the ground isn't used on it.
 */
function colorsOf({ colors }: Kit): Pick<FilmLook, "ground" | "ink" | "accent"> {
  const known = colors.flatMap(({ name, hex }) => ({ name: name.toLowerCase(), hex: readHex(hex) ?? "" })).filter(({ hex }) => hex);
  const named = (pattern: RegExp): string | undefined => known.find(({ name }) => pattern.test(name))?.hex;
  const paper = named(/\b(paper|ground|background)\b/);
  const ground = paper ?? known.find(({ hex }) => luminance(hex) < 0.05)?.hex;
  if (!ground) return {};
  const reads = (hex: string | undefined): hex is string => hex !== undefined && contrast(hex, ground) >= READS;
  const ink = [named(/\b(ink|text)\b/), known.find(({ hex }) => vividness(hex) < 60 && reads(hex))?.hex].find(reads) ?? (luminance(ground) > 0.18 ? "#141414" : "#F4F2EE");
  const accent = [named(/\b(signal|accent)\b/), ...known.filter(({ hex }) => vividness(hex) > 60).map(({ hex }) => hex)].find(reads) ?? ink;
  return { ground, ink, accent };
}

/** How the words of a film are set, or nothing when its kit has no say in it. */
export function lookOf(kit: Kit, all: readonly EntityOf<"asset">[], project: Pick<EntityOf<"project">, "id">): FilmLook | undefined {
  // Files of another film stay there.
  const assets = all.filter(({ projectId }) => projectId === null || projectId === project.id);
  const faceOf = (family: string | undefined): Face | undefined => {
    if (!family) return undefined;
    const assetId = fileFor(family, assets);
    return assetId ? { family, assetId } : OWN.includes(family) ? { family } : undefined;
  };
  const [first, second] = kit.fonts;
  const head = faceOf(first);
  const small = faceOf(second);
  const read = kit.fonts.toSpliced(0, 1).toReversed().map(faceOf).find((face) => face !== undefined);
  const look = { ...(head && { head }), ...(small && { small }), ...(read && { read }), ...colorsOf(kit) };
  return Object.keys(look).length > 0 ? look : undefined;
}

/** A film the kit has for the start or the end, a picture, or words for a card. */
export type Bookend = { assetId: string } | { text: string };

/** How its films end. A kit that doesn't say still has a mark or a name to close with. */
export const outroOf = (kit: Kit): Bookend | undefined => kit.outro ?? (kit.brand ? { text: kit.taglines[0] ?? kit.name } : undefined);

/** The first of its marks that a browser can draw. */
export const logoOf = (kit: Kit, assetOf: (id: string) => AssetData | undefined): string | undefined => kit.logoAssetIds.find((id) => assetOf(id)?.media === "image" && assetOf(id)?.rights !== "blocked");

/** A film for a screen of another shape would lose its words at the sides. */
export const isSameShape = (one: { width: number; height: number }, other: { width?: number | undefined; height?: number | undefined }): boolean =>
  other.width !== undefined && other.height !== undefined && Math.abs(Math.log(one.width / one.height / (other.width / other.height))) < 0.1;

/** An address as people write it, such as whistle-stop.example. */
const ADDRESS = /(?:https?:\/\/)?(?:[a-z0-9-]+\.)+[a-z]{2,}(?:\/[^\s.,]*)?/i;

/** The card that stands in for the kit's own film where that doesn't fit: its mark, with what it says. */
export function cardOf(kit: Kit, said: string | undefined, assetOf: (id: string) => AssetData | undefined): { text: { title?: string; link?: string }; logo: string | undefined } {
  const logo = logoOf(kit, assetOf);
  const lines = [...(said ? [said] : []), ...kit.taglines, ...(kit.brand?.data.endCards.flatMap((card) => ("text" in card ? card.text : [])) ?? [])];
  // Where to go is only ever what the kit says itself.
  const link = lines.map((line) => ADDRESS.exec(line)?.[0]).find(Boolean);
  const words = lines.map((line) => line.replace(ADDRESS, "").trim()).filter(Boolean);
  // The mark says the name already.
  const title = logo ? words.slice(0, 1).find((line) => !isItsName(kit, line)) : (words[0] ?? kit.name);
  return { text: { ...(title && { title }), ...(link && { link }) }, logo };
}

/** Words that say nothing but the brand's name, however they are written. */
export const isItsName = (kit: Kit, line: string): boolean => plain(line) !== "" && plain(line) === plain(kit.name);

/** One of the kit's own sounds, when a cue names it: `SOUND: App send sound ("over")`. */
export function soundIn(kit: Kit, action: string, index: EntityIndex): { id: string; data: AssetData } | undefined {
  const cue = cueOf(action);
  if (!cue) return undefined;
  const wanted = plain(cue);
  for (const id of kit.sonicAssetIds) {
    const data = index.asset(id);
    if (data && wanted && plain(data.name.replace(/\.\w+$/, "")) === wanted) return { id, data };
  }
  return undefined;
}
