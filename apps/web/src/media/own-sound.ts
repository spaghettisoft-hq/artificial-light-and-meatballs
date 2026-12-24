/*
 * Everything ALM plays aloud is told here, so that an open microphone can keep it out of what he says. It
 * costs nothing for as long as nobody listens.
 */

/** Something that plays. `node` is all of its sound. An element outside of Web Audio has none, and only says when it plays. */
export type Source = { node?: AudioNode; isPlaying: () => boolean; hush: () => void };
/** An open microphone. Two are open for a moment when he stops and goes right on. */
type Ear = {
  /** Begins to listen in on something, and returns how to end that. */
  hear: (source: Source) => () => void;
  /** He wanted it quiet, so what comes next is his. */
  onHush: () => void;
};

const sources = new Map<Source, Map<Ear, () => void>>();
const ears = new Set<Ear>();

/** Call it once for each thing that plays, and what it returns when that is gone. `hush` stops it where it is. */
export function playsAloud(source: Source): () => void {
  sources.set(source, new Map([...ears].map((ear) => [ear, ear.hear(source)])));
  return () => {
    for (const end of sources.get(source)?.values() ?? []) end();
    sources.delete(source);
  };
}

/** For a video or a sound outside of Web Audio. */
export const elementAloud = (element: HTMLMediaElement): (() => void) =>
  playsAloud({ isPlaying: () => !element.paused && !element.muted && element.volume > 0, hush: () => element.pause() });

/** For a microphone: hears everything that plays, now and later, until the answer is called. */
export function listenToOwn(ear: Ear): () => void {
  ears.add(ear);
  for (const [source, ends] of sources) ends.set(ear, ear.hear(source));
  return () => {
    ears.delete(ear);
    for (const ends of sources.values()) {
      ends.get(ear)?.();
      ends.delete(ear);
    }
  };
}

/** Whether something plays, and whether that is something nobody can listen in on. */
export const isAloud = (): boolean => [...sources.keys()].some(({ isPlaying }) => isPlaying());
export const isUnknown = (): boolean => [...sources.keys()].some(({ node, isPlaying }) => !node && isPlaying());

/** He wants to be heard, so all of it stops. */
export function hushAll(): void {
  for (const { isPlaying, hush } of sources.keys()) if (isPlaying()) hush();
  for (const { onHush } of ears) onHush();
}
