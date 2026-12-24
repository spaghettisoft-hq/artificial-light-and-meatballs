import * as z from "zod/mini";
import { here } from "../shell/router";
import { roomIn } from "../shell/rooms";
import type { Step, Store } from "../store";
import { startWork, type Work } from "./jobs";

/** What the crew says when it is done. */
const answer = z.object({
  reply: z.string(),
  changeIds: z._default(z.array(z.string()), []),
  places: z._default(z.array(z.object({ label: z.string(), sceneId: z.optional(z.string()), href: z.optional(z.string()) })), []),
});
export type Answer = z.infer<typeof answer>;

export const answerOf = (work: Work): Answer | null => answer.safeParse(work.result).data ?? null;

/** A sentence to the crew, with what is on his screen, so "this line" means something. */
export function askCrew(store: Store, projectId: string, prompt: string): string {
  return startWork(store, "crew", projectId, { prompt, context: screenOf(store, projectId) });
}

export function screenOf(store: Store, projectId: string): Record<string, unknown> {
  const place = here();
  const type = store.get("project", projectId)?.data.type;
  if (place.kind !== "project" || place.id !== projectId || !type) return {};
  const { scene, beat, cut, f } = place.at;
  const room = roomIn(type, place.room)?.id;
  return { ...(room && { room }), ...(scene && { sceneId: scene }), ...(beat && { beatId: beat }), ...(cut && { cutId: cut }), ...(f !== undefined && { frame: f }) };
}

/** Other ways to say one line. They arrive in the list of alternates by themselves. */
export function askForLines(store: Store, projectId: string, beatId: string): string {
  return startWork(store, "crew", projectId, { prompt: "", context: { ask: "alternates", beatId } });
}

export const isLineWork = ({ input }: Work, beatId?: string): boolean => {
  const context = z.object({ ask: z.literal("alternates"), beatId: z.string() }).safeParse(input.context).data;
  return context !== undefined && (beatId === undefined || context.beatId === beatId);
};

/** Work with a place of its own on the page, so it isn't part of the conversation. */
export const isAside = ({ input }: Work): boolean => z.object({ ask: z.string() }).safeParse(input.context).success;

/** Takes back everything one answer changed, the last change first. */
export async function undoAnswer(store: Store, { changeIds }: Pick<Answer, "changeIds">): Promise<void> {
  // One after another, because an older one can only go once the newer one on top of it has.
  for (const changeId of changeIds.toReversed()) await store.undoChange(changeId);
}

/** Changes that belong together, the oldest first in each. Only this page knows of them. */
const together = new WeakMap<Store, (readonly string[])[]>();
/** From here on one undo takes back all of these. */
export const actTogether = (store: Store, changeIds: readonly string[]): void => void together.set(store, [...(together.get(store) ?? []), changeIds]);

/** Everything that was done in the same request as this step, when it was one of several. */
function requestOf(store: Store, { changeId, origin, projects }: Step): readonly string[] {
  const id = origin ?? changeId;
  const ours = together.get(store)?.findLast((ids) => ids.includes(id));
  if (ours) return ours;
  const jobs = [...projects].flatMap((projectId) => store.list("job", projectId));
  return jobs.map(({ data }) => answer.safeParse(data.result).data?.changeIds ?? []).find((ids) => ids.includes(id)) ?? [];
}

/** After Cmd+Z took back one change of a request, takes back the rest, so one key undoes all of it. */
export function finishUndo(store: Store, step: Step): void {
  void undoAnswer(store, { changeIds: requestOf(store, step).filter((id) => !store.isTakenBack(id)) });
}

/** The same the other way: one key brings a whole request back, in the order it happened. */
export function finishRedo(store: Store, step: Step): void {
  const request = requestOf(store, step);
  for (let next = store.nextRedo; next && request.includes(next.origin ?? next.changeId); next = store.nextRedo) store.redo();
}
