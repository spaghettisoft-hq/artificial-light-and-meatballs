import * as z from "zod/mini";
import type { EntityOf } from "../../../web/src/protocol/index.ts";
import { askWords } from "../agents/ask.ts";
import { MODELS } from "../agents/models.ts";
import { page, part, readRole } from "../agents/prompts.ts";
import { AgentError } from "../agents/types.ts";
import { Desk, idsIn, type Rules } from "../crew/desk.ts";
import { scriptWithIds } from "../crew/script.ts";
import { placed, timecode } from "../crew/timing.ts";
import { CREW, isApproved } from "../crew/words.ts";
import { Refused } from "../http.ts";
import { defineJob, type JobContext, JobError } from "../job.ts";
import { patchOf } from "../library.ts";
import { Snapshot } from "../snapshot.ts";
import { describeBrand, describePerson } from "../writers/brief.ts";

type Note = EntityOf<"note">;

const TOOLS = new Set(["read_project", "read_scene", "find", "edit_script", "add_alternates", "list_characters", "add_character_note", "propose_shot", "history", "update_note"]);
const WAITING = new Set<Note["data"]["state"]>(["queued", "sent", "working", "failed"]);
const MINUTES_EACH = 2;

/** Does the notes he sent, one after another, and leaves each one done or with a plain reason why not. */
export const notes = defineJob({
  type: "notes",
  slots: 1,
  input: z.object({ noteIds: z.array(z.string()).check(z.minLength(1)) }),
  result: z.object({ done: z.array(z.string()), failed: z.array(z.string()) }),
  async run(ctx, { noteIds }) {
    const before = await Snapshot.read(ctx.http, ctx.projectId, ctx.signal);
    const waiting = noteIds.flatMap((id) => before.get("note", id) ?? []).filter(({ data }) => WAITING.has(data.state));
    // They are done in order. If the worker went down halfway, the first one left may be half done.
    const [halfDone] = before.isSecondTry(ctx.jobId) ? waiting.filter(({ data }) => data.state === "working") : [];
    if (halfDone) await wrapUp(ctx, [halfDone], "The crew was cut off in the middle of this one. Look at the scene, then send it again.");
    const wanted = waiting.filter((note) => note !== halfDone);
    if (wanted.length === 0) return { done: [], failed: halfDone ? [halfDone.id] : [] };
    await start(ctx, wanted);
    const now = await Snapshot.read(ctx.http, ctx.projectId, ctx.signal);
    const mine = wanted.flatMap(({ id }) => now.get("note", id) ?? []);
    const problem = await work(ctx, now, mine);
    ctx.signal.throwIfAborted();
    const result = await wrapUp(ctx, mine, problem ?? "The crew didn't get to this one. Send it again.");
    if (problem && result.done.length === 0) throw new JobError(problem);
    return { done: result.done, failed: [...(halfDone ? [halfDone.id] : []), ...result.failed] };
  },
});

/** They all move to working at once, which is what he sees first. */
async function start(ctx: JobContext, wanted: readonly Note[]): Promise<void> {
  const ops = wanted.filter(({ data }) => data.state !== "working").map((note) => patchOf(note, { state: "working", reply: null }));
  if (ops.length > 0) await ctx.writes.signedBy(CREW).change("start", ops.length === 1 ? "Started on a note" : `Started on ${ops.length} notes`, ops);
}

/** Lets one agent loose on all of them, so it knows how they fit together. It answers with what went wrong. */
async function work(ctx: JobContext, now: Snapshot, mine: readonly Note[]): Promise<string | undefined> {
  /** How many edits belong to notes that are finished. A refused update leaves its edit for the next try. */
  let counted = 0;
  let answered = 0;
  let finished = 0;
  const review: Rules["review"] = async ({ name, args }, edits) => {
    if (name === "update_note") {
      if (!mine.some(({ id }) => id === args.noteId)) return "That note isn't one of yours.";
      const latest = edits.length > counted ? edits.at(-1) : undefined;
      if (latest) args.changeId = latest.changeId;
      else delete args.changeId;
      answered = edits.length;
      return undefined;
    }
    const isWrite = name === "edit_script" || name === "add_alternates" || name === "propose_shot";
    if (!isWrite) return undefined;
    const fresh = await Snapshot.read(ctx.http, ctx.projectId, ctx.signal);
    return idsIn(args, ["after"]).some((id) => isApproved(fresh, id)) ? "That scene is approved, so it stays as it is. Mark the note failed and say so." : undefined;
  };
  const onDone: Rules["onDone"] = ({ name, args }) => {
    if (name !== "update_note" || args.state === "working") return;
    counted = answered;
    ctx.progress(++finished / (mine.length + 1), `${finished} of ${mine.length} notes`);
  };
  await using desk = await Desk.open({ job: ctx, signature: CREW, projectId: now.project.id, tools: TOOLS, knows: (id) => now.has(id), review, onDone });
  const prompt = page(
    part("The film", [`“${now.project.data.title}” project=${now.project.id}, ${now.project.data.fps} frames a second.`, now.project.data.idea ?? ""]),
    part("The brand", describeBrand(now)),
    part("The cast", now.cast.map(describePerson)),
    part("The script", scriptWithIds(now)),
    part("The director's notes, in order", mine.map((note, index) => `${index + 1}. ${describeNote(now, note)}`)),
  );
  try {
    const limits = { folder: ctx.folder, signal: ctx.signal, minutes: 2 + MINUTES_EACH * mine.length, mayRetry: () => !desk.mayHaveActed };
    await askWords({ model: MODELS.notes, role: page(await readRole("notes"), await readRole("kit")), prompt, tools: desk.url }, limits);
    return undefined;
  } catch (error) {
    if (!(error instanceof AgentError)) throw error;
    return error.message;
  }
}

function describeNote(now: Snapshot, { id, rev, data }: Note): string {
  const { cutId, start, sceneId, beatId, shotId } = data.target;
  const beat = now.get("beat", beatId);
  const { film } = now;
  const at = momentOf(now, data.target);
  const inCut = cutId && at !== undefined ? placed(now.get("cut", cutId)?.data.sections ?? []).find((one) => at >= one.start && at < one.end) : undefined;
  const inFilm = !cutId && at !== undefined ? film.scenes.find((one) => at >= one.at && at < one.at + one.frames) : undefined;
  const scene = now.get("scene", sceneId ?? beat?.data.sceneId ?? now.get("shot", shotId)?.data.sceneId ?? inCut?.section.sceneId ?? inFilm?.id);
  const number = now.scenes.findIndex((one) => one.id === scene?.id) + 1;
  const place = [
    scene && `scene ${number}, “${scene.data.title}”, scene=${scene.id}`,
    beat && `the line “${beat.data.line}”, beat=${beat.id}`,
    at !== undefined && start !== undefined && `at ${timecode(at, film.fps)} in the ${cutId ? "cut" : "film"}`,
  ].filter(Boolean);
  return `“${data.body}” (${place.join(", ") || "about the whole film"}) note=${id} rev=${rev}`;
}

/** A note on the live film counts from the start of its line, or else its shot, or else its scene. */
export function momentOf({ film }: Pick<Snapshot, "film">, { cutId, start, beatId, shotId, sceneId }: Note["data"]["target"]): number | undefined {
  if (start === undefined || cutId) return start;
  const spans: [readonly { id: string; at: number }[], string | undefined][] = [[film.beats, beatId], [film.shots, shotId], [film.scenes, sceneId]];
  const named = spans.find(([, id]) => id !== undefined);
  if (!named) return start;
  const from = named[0].find(({ id }) => id === named[1])?.at;
  return from === undefined ? undefined : from + start;
}

/** Whatever is still open when the agent leaves gets an honest answer instead of hanging there. */
async function wrapUp({ http, writes, projectId, signal }: JobContext, mine: readonly Note[], why: string): Promise<{ done: string[]; failed: string[] }> {
  const after = await Snapshot.read(http, projectId, signal);
  const left = mine.flatMap(({ id }) => after.get("note", id) ?? []);
  const open = left.filter(({ data }) => data.state === "working");
  for (const note of open) {
    await writes.signedBy(CREW).change(`left/${note.id}`, "Couldn't do a note", [patchOf(note, { state: "failed", reply: why })]).catch((error: unknown) => {
      // He may have thrown it away a moment ago.
      if (!(error instanceof Refused)) throw error;
    });
  }
  const failed = [...open, ...left.filter(({ data }) => data.state === "failed")].map(({ id }) => id);
  return { done: left.filter(({ data }) => data.state === "done" || data.state === "seen").map(({ id }) => id), failed };
}
