import * as z from "zod/mini";
import { coveredBeats, shotsInOrder, speaksIn } from "../../../web/src/production/read.ts";
import { askFor } from "../agents/ask.ts";
import { MODELS } from "../agents/models.ts";
import { page, part, readRole } from "../agents/prompts.ts";
import type { JobContext } from "../job.ts";
import { Reading } from "../reading.ts";
import { Snapshot } from "../snapshot.ts";
import { describeBrand } from "../writers/brief.ts";

const MINUTES = 2;

/** A shot that gets more than one take, and why. */
export const secondTakes = z.object({ shotId: z.string(), takes: z.number(), why: z.string() });
const answer = z.object({ again: z.array(z.object({ shot: z.number(), why: z.string() })) });

/** Which shots carry the film, so that he has two takes of them to choose from. All others get one. */
export async function planTakes(ctx: JobContext): Promise<z.infer<typeof secondTakes>[]> {
  const { http, projectId, signal, folder } = ctx;
  const film = await Snapshot.read(http, projectId, signal);
  const now = new Reading(film.all);
  const shots = shotsInOrder(now, film.project.id);
  if (shots.length === 0) return [];
  const most = Math.max(1, Math.floor(shots.length / 4));
  const text = shots.map((shot, index) => {
    const lines = coveredBeats(now, shot).map(({ data }) => `${data.speaker ? `${data.speaker}: ` : ""}${data.line}${data.action ? ` (${data.action})` : ""}`);
    const seen = [now.get("scene", shot.data.sceneId)?.data.action, shot.data.camera].filter(Boolean).join(" ");
    return [`${index + 1}. ${seen}${speaksIn(now, shot) ? " Somebody speaks on camera." : ""}`, ...lines].join("\n");
  });
  const { again } = await askFor(
    {
      model: MODELS.planner, role: await readRole("planner"), shape: answer,
      prompt: page(part("The film", film.project.data.title), part("The brand", describeBrand(film) || ""), part("The shots, in order", text.join("\n\n")), `At most ${most} of these ${shots.length} get a second take.`),
      check: (said) => (said.again.some(({ shot }) => !shots[shot - 1]) ? `The shots are numbered 1 to ${shots.length}.` : undefined),
    },
    { folder, signal, minutes: MINUTES },
  );
  const seen = new Set<string>();
  return again.flatMap(({ shot, why }) => {
    const id = shots[shot - 1]?.id;
    if (!id || seen.has(id)) return [];
    seen.add(id);
    return [{ shotId: id, takes: 2, why: why.trim() }];
  }).slice(0, most);
}
