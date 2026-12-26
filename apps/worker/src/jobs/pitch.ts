import * as z from "zod/mini";
import type { DataOf } from "../../../web/src/protocol/index.ts";
import { settingsIn } from "../../../web/src/protocol/settings.ts";
import { askFor } from "../agents/ask.ts";
import { page, part, readRole } from "../agents/prompts.ts";
import { AgentError, CantSee } from "../agents/types.ts";
import { follow, settings } from "../chain.ts";
import { defineJob, type JobContext, JobError } from "../job.ts";
import { providerIn, signed } from "../providers/legacy.ts";
import { hasCapability } from "../providers/registry.ts";
import { Snapshot } from "../snapshot.ts";
import { describeRow, rowsOf } from "../writers/breakdown.ts";
import type { Kit } from "../../../web/src/kit/kit-of.ts";
import { briefFor, earlierRounds, isWholeFilm, kitFor } from "../writers/brief.ts";
import { checkSwearing } from "../writers/swearing.ts";
import { Card } from "../writers/card.ts";
import { LENSES, NO_LENS, type Writer, WRITERS, writersFor } from "../writers/cast.ts";
import { referencePictures } from "../writers/pictures.ts";

type Pitch = DataOf<"pitch">;

/** A take on a page and a half has fifty lines. */
const MINUTES = 6;

const line = z.object({ row: z.string(), speaker: z.string(), text: z.string(), action: z.string() });
const answer = z.object({
  title: z.string(),
  premise: z.string(),
  parts: z.array(z.object({ rows: z.array(z.string()), name: z.string(), what: z.string(), approach: z.string(), lines: z.array(line).check(z.minLength(1)) })).check(z.minLength(1)),
  why: z.string(),
});

/** The same shape while it is still being written, when anything may be missing. */
const partial = z.object({
  title: z.catch(z.string(), ""),
  premise: z.catch(z.string(), ""),
  parts: z.catch(z.array(z.object({
    rows: z.catch(z.array(z.string()), []), name: z.catch(z.string(), ""), what: z.catch(z.string(), ""), approach: z.catch(z.string(), ""),
    lines: z.catch(z.array(z.object({ row: z.catch(z.string(), ""), speaker: z.catch(z.string(), ""), text: z.catch(z.string(), ""), action: z.catch(z.string(), "") })), []),
  })), []),
  why: z.catch(z.string(), ""),
});

/** One to three writers who never see each other's work. Each pitch is there at once and fills in as it is written. */
export const pitch = defineJob({
  type: "pitch",
  slots: 2,
  input: z.object({ round: z.number(), writers: z._default(z.array(z.object({ vendor: z.string(), model: z.string() })), []), run: z.optional(z.string()), settings }),
  result: z.object({ pitchIds: z.array(z.string()), problems: z.array(z.string()) }),
  async run(ctx, { round, writers: wanted, run, settings: set }) {
    const now = await Snapshot.read(ctx.http, ctx.projectId, ctx.signal);
    const seated = await writersFor(round, wanted, settingsIn({ settings: set }).writers, ctx.signal, isWholeFilm(now)).catch((error: unknown) => {
      throw error instanceof AgentError ? new JobError(error.message, { cause: error }) : error;
    });
    const writers = seated.map((writer, index) => {
      const { vendor, model } = signed(writer.model);
      // By their place among those of one provider. What a provider writes with can change before the job runs again.
      const before = seated.slice(0, index).filter((one) => providerIn(one.model) === providerIn(writer.model));
      return { ...writer, id: ctx.writes.idFor(`pitch/${vendor}/${model}`), step: `pitch/${before.length}` };
    });
    if (writers.length === 0) throw new JobError("None of those writers work here.");
    const missing = writers.filter(({ id }) => !now.has(id));
    if (missing.length > 0) {
      const ops = missing.map(({ id, model, lens }) => ({ op: "create" as const, kind: "pitch", id, projectId: ctx.projectId, data: blank(round, { model, lens }) }));
      await ctx.writes.signedBy(WRITERS).change("start", "Writers started", ops);
    }
    const brief = page(briefFor(now), part("Their idea, row by row", rowsOf(now, "idea").map(describeRow)), earlierRounds(now, round));
    const images = await referencePictures(ctx, now);
    let done = 0;
    const next = run ? new NextStep(() => follow(ctx, { run, settings: set }, `write/${round}`, "write", { from: "drafts", round }), ctx.signal) : undefined;
    const problems = await Promise.all(
      writers.map(async (writer) => {
        const isReady = now.get("pitch", writer.id)?.data.status === "ready";
        const problem = isReady ? undefined : await write(ctx, writer, brief, kitFor(now), images);
        if (!problem) next?.oneMore();
        ctx.progress(++done / writers.length);
        return problem ? [problem] : [];
      }),
    );
    if (problems.flat().length === writers.length) throw new JobError(problems.flat().join(" "));
    await next?.now();
    return { pitchIds: writers.map(({ id }) => id), problems: problems.flat() };
  },
});

/** With two drafts there is something to choose from. A third gets this long to catch up. */
const ENOUGH = 2;
const CATCH_UP_MS = 60_000;

/** Starts the one script as soon as it may, and only once. */
class NextStep {
  private started: Promise<unknown> | undefined;
  private timer: NodeJS.Timeout | undefined;
  private ready = 0;
  private readonly start: () => Promise<unknown>;

  constructor(start: () => Promise<unknown>, signal: AbortSignal) {
    this.start = start;
    signal.addEventListener("abort", () => clearTimeout(this.timer), { once: true });
  }

  oneMore(): void {
    this.ready += 1;
    // What goes wrong here is tried again at the end, when somebody waits for it.
    if (this.ready === ENOUGH) this.timer = setTimeout(() => void this.now().catch(() => (this.started = undefined)), CATCH_UP_MS);
  }

  now(): Promise<unknown> {
    clearTimeout(this.timer);
    return (this.started ??= this.start());
  }
}

const blank = (round: number, { model, lens }: Writer): Pitch => ({ round, writer: signed(model), title: "", premise: "", lines: [], why: lens ? LENSES[lens] : NO_LENS, status: "writing" });

/** One writer from start to finish. It answers with what went wrong, if anything did. */
async function write(ctx: JobContext, { id, model, lens, step }: Writer & { id: string; step: string }, brief: string, kit: Kit, images: readonly string[]): Promise<string | undefined> {
  const card = new Card(ctx, id, (written) => {
    const read = partial.safeParse(written);
    if (!read.success) return undefined;
    // Until it says why, the card shows what the writer is going for.
    const { why, ...rest } = toPitch(ctx, id, read.data);
    return { ...rest, ...(why && { why }) };
  });
  try {
    const role = page(await readRole("writer"), await readRole("kit"), lens ? await readRole(`lenses/${lens}`) : "");
    const ask = (pictures: { images?: readonly string[] }) => askFor(
      { model, role, prompt: brief, shape: answer, check: (written) => checkSwearing(kit, written.parts.flatMap(({ lines }) => lines)), ...pictures, onPart: (written) => card.show(written) },
      { folder: ctx.folder, signal: ctx.signal, minutes: MINUTES, call: { jobId: ctx.jobId, attempt: ctx.attempt, step } },
    );
    const written = await ask(hasCapability(providerIn(model), "images") ? { images } : {}).catch((error: unknown) => {
      // The pictures only help. A model on this machine that can't see them writes from the words, for nothing.
      if (error instanceof CantSee) return ask({});
      throw error;
    });
    await card.finish({ ...toPitch(ctx, id, written), status: "ready" });
    return undefined;
  } catch (error) {
    ctx.signal.throwIfAborted();
    const why = error instanceof AgentError ? error.message : "This writer walked out. Ask for another round.";
    await card.finish({ status: "failed", why });
    return why;
  }
}

type Shown = Pick<Pitch, "title" | "premise" | "lines" | "why"> & { parts: NonNullable<Pitch["parts"]> };

function toPitch({ writes }: JobContext, pitchId: string, { title, premise, parts, why }: z.infer<typeof partial>): Shown {
  const made = parts.map(({ rows, name, what, approach, lines }, index) => {
    const partId = writes.idFor(`${pitchId}/part/${index}`);
    const said = lines.map(({ row, speaker, text, action }, at) => ({
      id: writes.idFor(`${pitchId}/${index}/${at}`), text: text.trim(), kept: false, part: partId,
      ...(speaker.trim() && { speaker: speaker.trim() }), ...(action.trim() && { action: action.trim() }), ...(row.trim() && { row: row.trim() }),
    }));
    return { lines: said.filter((one) => one.text || one.action), part: { id: partId, name: name.trim(), what: what.trim(), rows: rows.map((row) => row.trim()), ...(approach.trim() && { approach: approach.trim() }) } };
  });
  return { title: title.trim(), premise: premise.trim(), why: why.trim(), lines: made.flatMap((one) => one.lines), parts: made.map((one) => one.part) };
}
