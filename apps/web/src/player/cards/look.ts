import type { Film } from "../../film/film";
import { FACES } from "../../film/look";

/** A film's look with its faces as CSS families, ready to be put on a card. */
export type CardLook = { head?: string; small?: string; read?: string; ground?: string | undefined; ink?: string | undefined; accent?: string | undefined };
/** A typeface that has to be loaded first, under a name of its own, so no kit can change the app's type. */
export type FontFile = { family: string; assetId: string };

const familyIn = (sha256: string): string => `kit-${sha256.slice(0, 12)}`;

export function fontsIn({ look, media }: Pick<Film, "look" | "media">): FontFile[] {
  const files = FACES.flatMap((name) => {
    const assetId = look?.[name]?.assetId;
    const file = assetId && media[assetId];
    return assetId && file ? [{ family: familyIn(file.sha256), assetId }] : [];
  });
  return [...new Map(files.map((file) => [file.family, file])).values()];
}

export function cardLookOf({ look, media }: Pick<Film, "look" | "media">): CardLook | undefined {
  if (!look) return undefined;
  const faceOf = (name: (typeof FACES)[number]): string | undefined => {
    const face = look[name];
    if (!face?.assetId) return face?.family;
    const file = media[face.assetId];
    return file && familyIn(file.sha256);
  };
  const faces = Object.fromEntries(FACES.flatMap((name) => { const family = faceOf(name); return family ? [[name, family]] : []; })) as Pick<CardLook, (typeof FACES)[number]>;
  const { ground, ink, accent } = look;
  return { ...faces, ground, ink, accent };
}

/** Cards that look like something else: the studio's own, a phone, a design or a meme. */
const DRESSED = new Set(["line", "scene", "title", "mark", "end", "lower-third"]);
/** Letters as large as they fit, by how long the words are. Another face is wider or narrower than ALM's own. */
const FITS: Record<string, string> = { xl: "22 6", l: "16 5", m: "11.5 4.5", s: "8.4 3.6" };

export function wear(card: HTMLElement, template: string, look: CardLook | undefined): void {
  if (!look || !DRESSED.has(template)) return;
  const { head, small, read, ground, ink, accent } = look;
  const put = (property: string, value: string | undefined) => value && !card.style.getPropertyValue(property) && card.style.setProperty(property, value);
  put("--card-face", head && `"${head}"`);
  put("--card-small", small && `"${small}"`);
  put("--card-read", read && `"${read}"`);
  put("--card-color", ground);
  put("--card-ink", ink);
  put("--blue", accent);
  if (ground && ink) card.dataset.kit = "";
  if (!head) return;
  card.dataset.faced = "";
  for (const name of card.querySelectorAll<HTMLElement>(".alm-card-name")) {
    const size = /alm-size-(\w+)/.exec(name.className)?.[1] ?? "l";
    name.dataset.fit = FITS[size] ?? "16 5";
  }
}

const loading = new Map<string, Promise<boolean>>();

/** True once every face is there. One that can't be read leaves ALM's own in its place. */
export async function loadFonts(film: Pick<Film, "look" | "media">, urlOf: (assetId: string) => string | undefined): Promise<boolean> {
  if (typeof FontFace === "undefined") return false;
  const all = fontsIn(film).map(({ family, assetId }) => {
    const known = loading.get(family);
    if (known) return known;
    const url = urlOf(assetId);
    if (!url) return false;
    const asked = new FontFace(family, `url("${url}")`).load().then((face) => (document.fonts.add(face), true), () => (loading.delete(family), false));
    loading.set(family, asked);
    return asked;
  });
  return (await Promise.all(all)).every(Boolean);
}
