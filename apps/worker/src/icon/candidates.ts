import * as z from "zod/mini";

/** The icon links of a page, best first. An address can also hold the picture itself, as `data:`. */
export type Page = { icons: URL[]; manifest: URL | undefined };

type Link = { rel: string[]; href: string; size: number; type: string };

const ENTITIES: Readonly<Record<string, string>> = { amp: "&", quot: '"', lt: "<", gt: ">", "#39": "'", "#x27": "'", "#x2f": "/", "#47": "/" };
const plain = (value: string): string => value.replace(/&(#?\w+);/g, (whole, name: string) => ENTITIES[name.toLowerCase()] ?? whole);

/** "180x180 32x32" is 180, and "any" is as large as anybody wants. */
function sizeOf(sizes: string): number {
  if (/\bany\b/i.test(sizes)) return Number.MAX_SAFE_INTEGER;
  return Math.max(0, ...[...sizes.matchAll(/(\d+)x\d+/gi)].map(([, side]) => Number(side)));
}

function linksIn(html: string): Link[] {
  // What is in a comment or a script is not on the page.
  const page = html.replace(/<!--[\s\S]*?-->|<(script|style)\b[\s\S]*?<\/\1\s*>/gi, "");
  return [...page.matchAll(/<link\b((?:"[^"]*"|'[^']*'|[^'">])*)>/gi)].flatMap(([, inside = ""]) => {
    const said = new Map([...inside.matchAll(/([\w-]+)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'>]+))/g)].map(([, name = "", double, single, bare]) => [name.toLowerCase(), plain(double ?? single ?? bare ?? "").trim()]));
    const href = said.get("href");
    return href ? [{ rel: (said.get("rel") ?? "").toLowerCase().split(/\s+/), href, size: sizeOf(said.get("sizes") ?? ""), type: said.get("type") ?? "" }] : [];
  });
}

const addressOf = (href: string, base: URL): URL | undefined => (URL.canParse(href, base) ? new URL(href, base) : undefined);
const isSvg = ({ href, type }: Pick<Link, "href" | "type">): boolean => /svg/i.test(type) || /^data:image\/svg|\.svg(?:[?#]|$)/i.test(href);
const largestFirst = (a: { size: number }, b: { size: number }): number => b.size - a.size;

/** The pictures a page names: what a phone puts on its home screen, then drawings, then the rest. */
export function readPage(html: string, url: URL): Page & { touch: URL[]; drawings: URL[]; others: URL[] } {
  const base = addressOf(plain(/<base\b[^>]*\bhref\s*=\s*["']?([^"'\s>]+)/i.exec(html)?.[1] ?? ""), url) ?? url;
  const links = linksIn(html);
  const from = (which: (link: Link) => boolean) => links.filter(which).sort(largestFirst).flatMap(({ href }) => addressOf(href, base) ?? []);
  const isTouch = ({ rel }: Link) => rel.some((each) => each.startsWith("apple-touch-icon"));
  const isIcon = ({ rel }: Link) => rel.includes("icon");
  const touch = from(isTouch);
  const drawings = from((link) => isIcon(link) && isSvg(link));
  const others = from((link) => isIcon(link) && !isSvg(link));
  return { touch, drawings, others, icons: [...touch, ...drawings, ...others], manifest: from(({ rel }) => rel.includes("manifest"))[0] };
}

const manifest = z.object({ icons: z.optional(z.array(z.object({ src: z.string(), sizes: z.optional(z.string()), purpose: z.optional(z.string()) }))) });

/** The largest icon of a web app. One that is meant to be cut to a shape, or has a single color, comes last. */
export function readManifest(text: string, url: URL): URL[] {
  let said: unknown;
  try {
    said = JSON.parse(text);
  } catch {
    return [];
  }
  const icons = (manifest.safeParse(said).data?.icons ?? []).map(({ src, sizes = "", purpose = "any" }) => ({ src, size: sizeOf(sizes), isPlain: /\bany\b/.test(purpose) }));
  return icons.sort((a, b) => Number(b.isPlain) - Number(a.isPlain) || largestFirst(a, b)).flatMap(({ src }) => addressOf(src, url) ?? []);
}
