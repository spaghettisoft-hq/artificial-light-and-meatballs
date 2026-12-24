import * as z from "zod/mini";
import type { Store } from "../store";
import { type Answer, answerOf } from "./ask";
import { isGoing, startWork, type Work, workOf } from "./jobs";

/** A word about one scene. The crew changes that scene, and only that one, and draws it again. */
export function tuneScene(store: Store, projectId: string, sceneId: string, prompt: string): string {
  return startWork(store, "crew", projectId, { prompt, context: { ask: "scene", sceneId } });
}

const context = z.object({ ask: z.literal("scene"), sceneId: z.string() });

export type Tuning =
  | { type: "going"; work: Work; asked: string }
  | { type: "done"; work: Work; asked: string; answer: Answer }
  | { type: "failed"; work: Work; asked: string; why: string };

/** The last thing he said about a scene, and what came of it. */
export function tuningOf(store: Store, projectId: string, sceneId: string): Tuning | undefined {
  const work = workOf(store, "crew", projectId).findLast(({ input }) => context.safeParse(input.context).data?.sceneId === sceneId);
  if (!work) return undefined;
  const asked = String(work.input.prompt ?? "");
  if (isGoing(work)) return { type: "going", work, asked };
  const answer = answerOf(work);
  if (work.status === "succeeded" && answer) return { type: "done", work, asked, answer };
  return { type: "failed", work, asked, why: work.error ?? "This one didn’t work out." };
}
