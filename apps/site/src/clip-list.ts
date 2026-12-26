/** Anything with the name of a video in it, wherever it is and up to the next space or quote. It doesn't have to know how a page can show one. */
const VIDEO = /[^\s"'<>]+\.(?:mp4|m4v|mov|webm|ogv|m3u8)(?![a-z0-9])[^\s"'<>]*/gi;
/** All of it has to be one of ours. In front may only be what an attribute without quotes or a style has there. */
const CLIP = /^(?:src=|href=|url\()?(?:\.\/)?media\/([a-z0-9-]+\.mp4)\)?$/;

/**
 * The names of the clips that a page has, each once. A video from anywhere else throws, because it would be in no list,
 * and the page would go out without it.
 */
export function clipsOn(html: string): string[] {
  const names = Array.from(html.matchAll(VIDEO), ([address]) => {
    const name = CLIP.exec(address)?.[1];
    if (!name) throw new Error(`A clip has to be a file like media/one.mp4, and the page has ${address}.`);
    return name;
  });
  return [...new Set(names)].sort();
}
