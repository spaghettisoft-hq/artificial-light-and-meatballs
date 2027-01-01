import { copyFile, readFile } from "node:fs/promises";
import { join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod/mini";
import type { DataOf, EntityOf, Op } from "../../../web/src/protocol/index.ts";
import { askFor } from "../agents/ask.ts";
import { page, readRole } from "../agents/prompts.ts";
import { AgentError } from "../agents/types.ts";
import { placed } from "../crew/timing.ts";
import { Refused } from "../http.ts";
import { defineJob, type JobContext, JobError } from "../job.ts";
import { patchOf } from "../library.ts";
import { makeSheets, pickFrames, privateRanges, type Range } from "../panel/frames.ts";
import { isSeat, modelOf, papersFor, REPLACED, type Screening, type Seat, SEATS } from "../panel/seats.ts";
import { frameAt, type Made, rendered, wordsIn } from "../panel/words.ts";
import { isShareable, Snapshot } from "../snapshot.ts";
import { render } from "./render.ts";

const MINUTES = 6;
const MOST_FINDINGS = 4;
/** A long film takes a while to measure and copy. */
const READY_WITHIN_MS = 5 * 60_000;
const MOST_RENDERS = 5;

const finding = z.object({ from: z.string(), to: z.string(), severity: z.enum(["high", "medium", "low"]), what: z.string(), evidence: z.string() });
const findings = z.object({ findings: z.array(finding) });
const coldAnswer = z.object({ story: z.string(), findings: z.array(finding) });
type Finding = z.infer<typeof finding>;

/** Five people with one job each watch a finished cut. None of them hears another, and none can approve anything. */
export const panel = defineJob({
  type: "panel",
  slots: 1,
  input: z.object({ cutId: z.string(), seats: z._default(z.array(z.string()), []) }),
  result: z.object({ noteIds: z.array(z.string()), problems: z.array(z.string()), film: z.optional(rendered) }),
  async run(ctx, { cutId, seats: wanted }) {
    const seats = wanted.length > 0 ? wanted.filter(isSeat) : SEATS;
    if (seats.length === 0) throw new JobError("Nobody by that name sits on the panel.");
    const { now, cut, made } = await finishedCut(ctx, cutId);
    ctx.progress(0.02, "Setting up the screening");
    const hidden = privateRanges(now, cut);
    const sheets = await developSheets(ctx, now, cut, hidden);
    const read = async ({ data }: EntityOf<"asset">): Promise<string> => readFile(await ctx.files.download(data.sha256, data.mime, ctx.signal), "utf8");
    const captions = (await wordsIn(now, cut, read, made))?.filter(({ start }) => !hidden.some((range) => start >= range.start && start < range.end));
    const screening = { now, cut, captions };
    let done = 0;
    ctx.progress(0.1, "The panel is watching");
    const outcomes = await Promise.allSettled(
      seats.map(async (seat) => {
        const answer = await sit(ctx, seat, screening, sheets);
        done++;
        ctx.progress(0.1 + (0.9 * done) / seats.length, `${done} of ${seats.length} seats are in`);
        return answer;
      }),
    );
    // All of them have to be back before the job's folder goes away.
    const broken = outcomes.find((one) => one.status === "rejected");
    if (broken) throw broken.reason;
    const answers = outcomes.flatMap((one) => (one.status === "fulfilled" ? one.value : []));
    const problems = answers.flatMap(({ problem }) => problem ?? []);
    const isAllLost = problems.length === seats.length;
    if (!captions) problems.push("The script changed after this cut was rendered, so the panel watched without the words. Render it again for a full screening.");
    if (isAllLost) throw new JobError([...new Set(problems)].join(" "));
    return { noteIds: answers.flatMap(({ noteIds }) => noteIds), problems, ...(made && { film: made }) };
  },
});

type Ready = { now: Snapshot; cut: Screening["cut"]; /** The film, when this job made it. */ made?: Made | undefined };

/**
 * The cut with its film on it, measured and copied. One without a film is rendered now, so he has to ask
 * only once. An edit in the meantime takes the film off the cut, and then it is rendered again.
 */
async function finishedCut(ctx: JobContext, cutId: string): Promise<Ready> {
  let made: Made | undefined;
  let renders = 0;
  for (let until = performance.now() + READY_WITHIN_MS; ; await sleep(500, undefined, { signal: ctx.signal })) {
    const now = await Snapshot.read(ctx.http, ctx.projectId, ctx.signal);
    const cut = now.get("cut", cutId);
    if (!cut) throw new JobError("That cut isn't in ALM any more.");
    // Without its sections there is no telling whether a personal clip is in there.
    if (cut.data.sections.length === 0) throw new JobError("ALM doesn't know what this cut is made of, so it can't be shown to outside models.");
    const { renderAssetId } = cut.data;
    if (!renderAssetId) {
      if (++renders > MOST_RENDERS) throw new JobError("The cut kept changing before the panel could watch it. Show it again when the edits are done.");
      made = rendered.parse(await render.run(ctx, { cutId, preset: "review" }));
      until = performance.now() + READY_WITHIN_MS;
      continue;
    }
    const film = now.get("asset", renderAssetId)?.data;
    if ((film?.fps && film.frames) || performance.now() > until) return { now, cut, made: made?.assetId === renderAssetId ? made : undefined };
    ctx.progress(undefined, "Threading the film");
  }
}

async function developSheets({ files, folder, signal }: JobContext, now: Snapshot, cut: Screening["cut"], hidden: readonly Range[]): Promise<string[]> {
  const render = now.get("asset", cut.data.renderAssetId);
  if (!render) throw new JobError("Render this cut first, so the panel has something to watch.");
  // What is private inside it is hidden frame by frame.
  if (!isShareable(render.data)) throw new JobError("This cut can't be shown to outside models, so the panel can't watch it.");
  const { fps, frames, derived, sha256, mime } = render.data;
  if (!fps || !frames) throw new JobError("This cut is still being prepared. Try again in a minute.");
  const cached = await files.download(derived.proxy ?? sha256, derived.proxy ? "video/mp4" : mime, signal);
  // The cache may be trimmed while the panel sits.
  const video = join(folder, "cut.mp4");
  await copyFile(cached, video);
  // Past the last section ALM can't say what a frame shows.
  const total = Math.min(frames, framesOf(cut));
  const picked = pickFrames({ total, fps, sections: cut.data.sections, hidden });
  if (picked.length === 0) throw new JobError("Everything in this cut is personal footage, so nobody outside may watch it.");
  return makeSheets({ video, frames: picked, fps, folder, signal });
}

const framesOf = ({ data }: Screening["cut"]): number => data.sections.reduce((sum, { frames }) => sum + frames, 0);

type Answer = { noteIds: string[]; problem?: string };

async function sit(ctx: JobContext, seat: Seat, screening: Screening, sheets: readonly string[]): Promise<Answer> {
  const papers = papersFor(seat, screening);
  if (!papers) return { noteIds: [], problem: "This film has no brand kit, so nobody checked its claims." };
  const shape = seat === "coldViewer" ? coldAnswer : findings;
  const { fps } = screening.cut.data.format;
  const total = framesOf(screening.cut);
  try {
    const answer = await askFor(
      { model: modelOf(seat), role: page(await readRole("panel/member"), await readRole(`panel/${seat}`)), prompt: papers, images: sheets, shape, check: (said) => checkTimes(said.findings, fps, total) },
      { folder: ctx.folder, signal: ctx.signal, minutes: MINUTES },
    );
    const story = "story" in answer && typeof answer.story === "string" ? answer.story : undefined;
    return { noteIds: await leaveNotes(ctx, seat, screening, answer.findings.slice(0, MOST_FINDINGS), story) };
  } catch (error) {
    ctx.signal.throwIfAborted();
    // One seat that can't hand in its findings doesn't end the screening for the others.
    if (error instanceof AgentError || error instanceof Refused) return { noteIds: [], problem: error.message };
    throw error;
  }
}

function checkTimes(all: readonly Finding[], fps: number, total: number): string | undefined {
  const wrong = all.flatMap(({ from, to }) => [from, to]).filter((time) => (frameAt(time, fps) ?? Infinity) > total);
  return wrong.length > 0 ? `These are not times in the film, written like 0:07:12: ${wrong.join(", ")}` : undefined;
}

type Note = DataOf<"note">;

/** Findings wait as drafts until the director says which are worth doing. This seat's older drafts make room. */
async function leaveNotes({ writes, projectId }: JobContext, seat: Seat, { now, cut }: Screening, all: readonly Finding[], story: string | undefined): Promise<string[]> {
  const { fps } = cut.data.format;
  const sections = placed(cut.data.sections);
  const base = { state: "draft", source: "panel", seat } as const;
  const notes: Note[] = all.map(({ from, to, severity, what, evidence }) => {
    const start = frameAt(from, fps) ?? 0;
    const sceneId = sections.find((one) => start >= one.start && start < one.end)?.section.sceneId;
    const end = Math.max(start + 1, frameAt(to, fps) ?? 0);
    return { ...base, severity, body: `${what.trim()}\n${evidence.trim()}`, target: { cutId: cut.id, start, end, ...(sceneId && { sceneId }) } };
  });
  if (story) notes.unshift({ ...base, severity: "low", body: `What I saw: ${story.trim()}`, target: { cutId: cut.id } });
  const old = now.list("note").filter(({ data }) => data.source === "panel" && data.seat === seat && data.state === "draft" && data.target.cutId === cut.id);
  const made = notes.map((data, index) => ({ op: "create" as const, kind: "note", id: writes.idFor(`${seat}/${index}`), projectId, data }));
  const cleared: Op[] = old.filter(({ id }) => !made.some((note) => note.id === id)).map((note) => patchOf(note, { state: "superseded", dismissedWhy: REPLACED }));
  const ops = [...cleared, ...made.filter(({ id }) => !now.has(id))];
  if (ops.length > 0) await writes.signedBy("The panel").change(seat, "Screened a cut", ops);
  return made.map(({ id }) => id);
}
