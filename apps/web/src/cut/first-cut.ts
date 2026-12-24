import type { Film } from "../film";
import type { DataOf, PatchOf } from "../protocol";
import type { Reader } from "../store/reader";
import { freeze } from "./edit/freeze";
import { readable } from "./words/reading";

/** Counts every cut there is, so a name is never used twice. */
export const nextNumber = (store: Reader, projectId: string): number => Math.max(0, ...store.list("cut", projectId).map(({ data }) => data.number)) + 1;

const PLANNING: readonly DataOf<"project">["stage"][] = ["idea", "writing", "board", "production"];

/** The live film as the next cut, and what the project becomes with it. Nothing when there is nothing in it. */
export function frozen(store: Reader, projectId: string, film: Film, cutId: string): { cut: DataOf<"cut">; project: PatchOf<"project"> } | undefined {
  const project = store.get("project", projectId);
  if (!project || film.segments.length === 0) return undefined;
  const mix = store.get("cut", project.data.mainCutId)?.data.mix;
  const basis = Object.fromEntries(store.list("scene", projectId).map((scene) => [scene.id, scene.rev]));
  const cut = freeze({ film, number: nextNumber(store, projectId), mix, basis });
  const end = cut.sections.reduce((sum, { frames }) => sum + frames, 0);
  return {
    // The storyboard shows a line for as long as it is said. In a cut it stays until it can be read.
    cut: { ...cut, ...(cut.captions && { captions: readable(cut.captions, film.fps, end) }) },
    project: { mainCutId: cutId, ...(PLANNING.includes(project.data.stage) && { stage: "cut" as const }) },
  };
}
