/** Anything that looks like the address of a video, wherever it is. It doesn't have to know how a page can show one. */
const VIDEO = /[^\s"'<>()=,;]+\.(?:mp4|m4v|mov|webm)(?![a-z0-9])[^\s"'<>(),;]*/gi;
const CLIP = /^(?:\.\/)?media\/([a-z0-9-]+\.mp4)$/;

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
