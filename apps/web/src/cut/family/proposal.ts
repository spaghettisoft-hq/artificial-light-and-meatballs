import type { Block } from "./scenes";

/** Frames that count as one when scenes are packed. A quarter of a second is close enough. */
const GRAIN = 6;
/** Pictures without words tell some of the story too. */
const SILENT_WORTH = 0.35;
/** The scene before the last holds the punchline. */
const PUNCHLINE_WORTH = 1.6;

/**
 * Which scenes to keep for a shorter film. It opens the way the film opens and ends the way it ends,
 * and in between it keeps as much of what is said as fits. He changes what he likes from there.
 */
export function propose(blocks: readonly Block[], frames: number): Set<string> {
  const kept = new Set<string>();
  let room = frames;
  const take = (block: Block | undefined) => {
    if (!block || kept.has(block.id) || block.frames > room) return;
    kept.add(block.id);
    room -= block.frames;
  };
  take(blocks.at(-1));
  take(blocks[0]);
  const middle = blocks.filter(({ id }) => !kept.has(id));
  const punchline = blocks.at(-2)?.id;
  const worth = ({ id, spoken, frames: length }: Block) => (spoken + length * SILENT_WORTH) * (id === punchline ? PUNCHLINE_WORTH : 1);
  for (const id of pack(middle, Math.floor(room / GRAIN), worth)) kept.add(id);
  // A film has to have something in it.
  if (kept.size === 0 && blocks[0]) kept.add(blocks[0].id);
  return kept;
}

/** The set of scenes that is worth the most and still fits. */
function pack(blocks: readonly Block[], room: number, worth: (block: Block) => number): string[] {
  let best = Array.from({ length: room + 1 }, () => ({ worth: 0, ids: [] as string[] }));
  for (const block of blocks) {
    const size = Math.ceil(block.frames / GRAIN);
    best = best.map((now, space) => {
      const before = best[space - size];
      const sum = before ? before.worth + worth(block) : 0;
      return before && sum > now.worth ? { worth: sum, ids: [...before.ids, block.id] } : now;
    });
  }
  return best.at(-1)?.ids ?? [];
}
