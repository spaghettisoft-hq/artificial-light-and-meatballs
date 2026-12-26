/** A tag that can show a clip, with all that is in it. */
const TAG = /<(?:video|source)\b[^>]*>/gi;
const SOURCE = /\ssrc\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s>]+))/i;
const CLIP = /^(?:\.\/)?media\/([a-z0-9-]+\.mp4)$/;

/**
 * The names of the clips that a page shows, each once. Any other way to write one throws. A clip that isn't found here
 * would be in no list, and the page would go out without it.
 */
export function clipsOn(html: string): string[] {
  const names = Array.from(html.matchAll(TAG), ([tag]) => {
    const [, double, single, bare] = SOURCE.exec(tag) ?? [];
    const source = double ?? single ?? bare;
    const name = CLIP.exec(source ?? "")?.[1];
    if (!name) throw new Error(`A clip has to be a file like media/one.mp4, and the page has ${source ? `"${source}"` : tag}.`);
    return name;
  });
  return [...new Set(names)].sort();
}
