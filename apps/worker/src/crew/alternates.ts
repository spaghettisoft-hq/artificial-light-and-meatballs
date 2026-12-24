import * as z from "zod/mini";
import { newId } from "../../../web/src/protocol/index.ts";
import { askFor } from "../agents/ask.ts";
import { MODELS } from "../agents/models.ts";
import { page, part, readRole } from "../agents/prompts.ts";
import { toolName } from "../providers/registry.ts";
import { type JobContext, JobError } from "../job.ts";
import type { Snapshot } from "../snapshot.ts";
import { describeBrand, describePerson } from "../writers/brief.ts";
import { CREW, isApproved } from "./words.ts";

const answer = z.object({ alternates: z.array(z.object({ text: z.string(), why: z.string() })).check(z.minLength(3)) });

const plain = (text: string): string => text.toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ").trim();

/** Other ways to say one line. No tools and one answer, because he is waiting with the list open. */
export async function writeAlternates({ writes, folder, signal }: JobContext, now: Snapshot, beatId: string, wish: string): Promise<string> {
  const beat = now.get("beat", beatId);
  const scene = now.get("scene", beat?.data.sceneId);
  if (!beat || !scene) throw new JobError("That line isn't in the script any more.");
  if (isApproved(now, scene.id)) throw new JobError("That scene is approved. Set it back to Revise first.");
  if (!beat.data.line.trim()) throw new JobError("There is no line there yet. Write one, and the crew will play with it.");
  const { line, speaker, alternates } = beat.data;
  const author = { type: "agent" as const, name: toolName(MODELS.alternates.provider) };

  const around = now.beatsOf(scene.id).map((one) => `${one.id === beatId ? ">>> " : ""}${one.data.speaker ? `${one.data.speaker}: ` : ""}${one.data.line}${one.data.action ? ` (${one.data.action})` : ""}`);
  const cast = now.cast.find(({ data }) => data.name.toLowerCase() === speaker?.toLowerCase());
  const prompt = page(
    part("The film", now.project.data.idea ?? now.project.data.title),
    part("The brand", describeBrand(now)),
    part(`The scene: ${scene.data.title}`, [scene.data.action, ...around]),
    part("The line", `${speaker ? `${speaker}: ` : ""}${line}`),
    part("Who says it", cast ? describePerson(cast) : ""),
    part("Already on the list", alternates.map(({ text }) => `- ${text}`)),
    part("What the director asked for", wish),
  );
  const { alternates: written } = await askFor({ model: MODELS.alternates, role: page(await readRole("alternates"), await readRole("kit")), prompt, shape: answer }, { folder, signal, minutes: 1 });

  let added = 0;
  const isPlaced = await writes.signedBy(CREW).edit("alternates", beat, "More ways to say it", (data) => {
    const known = new Set([data.line, ...data.alternates.map(({ text }) => text)].map(plain));
    const fresh = written.filter(({ text }) => !known.has(plain(text)) && known.add(plain(text)));
    added = fresh.length;
    return { alternates: [...data.alternates, ...fresh.map(({ text, why }) => ({ id: newId(), text: text.trim(), why: why.trim(), author }))] };
  });
  if (!isPlaced) throw new JobError("That line was deleted before the crew got back.");
  return added === 1 ? "One more way to say it." : `${added} more ways to say it.`;
}
