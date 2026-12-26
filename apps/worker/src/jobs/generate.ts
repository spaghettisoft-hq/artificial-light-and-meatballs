import { setTimeout as sleep } from "node:timers/promises";
import * as z from "zod/mini";
import { probe } from "../../../../engines/media/probe.ts";
import { type PaidStep, type Recipe, recipe } from "../../../web/src/protocol/index.ts";
import type { Moderation } from "../../../web/src/protocol/kinds.ts";
import { Refused } from "../http.ts";
import { defineJob, type JobContext } from "../job.ts";
import { detail, log } from "../log.ts";
import { Trouble } from "../providers/keyed.ts";
import { type Made, NotSent, type Provider, type Standing } from "../providers/provider.ts";
import { type Hashes, orderWithHashes, providerOf, ReferenceChangedError } from "./order.ts";

const POLL_MS = 3_000;
/** The provider's id is worth waiting for, but not past the lease and the worker's own stop. */
const TELL_PATIENCE_MS = 100_000;
const LONGEST_MS = 3_600_000;
/** How long the provider may be out of reach before another worker takes a turn. */
const SILENCE_MS = 600_000;

type Paid = Pick<JobContext, "http" | "jobId" | "lease">;

/** The files it was priced with. One without files has none, and neither has one from before ALM wrote them down, which isn't sent any more. */
const referenceHashes = z.optional(z.record(z.string(), z.string()));
const input = z.union([
  z.object({ quoteId: z.string(), shotId: z.string(), takeId: z.string(), recipe, referenceHashes }),
  /** `line` is what the script said when it was priced. The provider speaks the recipe's prompt. */
  z.object({ quoteId: z.string(), beatId: z.string(), line: z.string(), speaker: z.optional(z.string()), recipe, referenceHashes }),
]);
type Input = z.infer<typeof input>;
/** What a file was made for. Nothing here is about money. */
type Subject = { shotId: string; takeId: string; recipe: Recipe } | { setId: string; recipe: Recipe } | { title: string; recipe: Recipe } | { beatId: string; line: string; recipe: Recipe };

/** One paid step. ALM answers a repeat with what already happened, so a lost answer is no harm. */
async function tell({ http, jobId, lease }: Paid, step: PaidStep): Promise<void> {
  await http.send(`/api/worker/jobs/${jobId}/paid`, { method: "POST", json: { lease, step }, patienceMs: TELL_PATIENCE_MS });
}

/**
 * Makes one take, or one voice for a line. The order of these steps is what keeps a crash from paying
 * twice. ALM hears before the provider is called and right after, and a job that may be out is only ever
 * followed up.
 */
export const generate = defineJob({
  type: "generate",
  // As many as ALM lets a provider work on. It hands out the next one only once the last has the provider's id.
  slots: 3,
  input,
  result: z.object({}),
  endsItself: { failed: (job, error, cause) => tell(job, { type: "unsent", error, ...(cause instanceof ReferenceChangedError && { referenceChanged: true }) }) },
  async run(ctx, input) {
    // Another worker already sent this one, so nothing that goes wrong here means it was never sent.
    const isOut = ctx.paid?.state === "submitted";
    if (isOut) ctx.handOver();
    const provider = providerOf(ctx, input.recipe);
    const id = isOut ? ctx.paid?.providerJobId : await send(ctx, provider, input.recipe, input.referenceHashes);
    if (id) await follow(ctx, provider, id, input);
    return {};
  },
});

/** Returns the provider's id, or nothing when ALM has already heard how it ended. */
async function send(ctx: JobContext, provider: Provider, wanted: Recipe, frozen: Hashes | undefined): Promise<string | undefined> {
  ctx.progress(undefined, "Getting the pictures ready");
  await provider.ready?.(ctx.signal);
  // After any waiting, so a clip that turned silent meanwhile is noticed. A file that isn't the one it was priced
  // with ends this here, before anybody is told that it goes out. ALM looks once more when it hears that.
  // Without a list of files nobody can say which ones the yes was to.
  if (!frozen && wanted.referenceAssetIds.length > 0) throw new ReferenceChangedError("Nobody wrote down which files this take was priced with, so nothing was sent. Ask for a new price.");
  const { order } = await orderWithHashes(ctx, wanted, frozen);
  ctx.signal.throwIfAborted();
  ctx.handOver();
  try {
    await tell(ctx, { type: "submitting" });
  } catch (error) {
    // The first try may have arrived without its answer. Nothing was sent, so it is safe to say so.
    if (!(error instanceof Refused) || error.code !== "already_submitted") throw error;
    await tell(ctx, { type: "unsent", error: "ALM lost its connection before this one was sent. Try it again." });
    return undefined;
  }
  ctx.progress(undefined, "Sending it");
  let id: string;
  try {
    // From here to the id nothing may stop this, not even a worker that has to close.
    id = await provider.submit(order);
  } catch (error) {
    log("a provider did not take a job", { job: ctx.jobId, error: detail(error) });
    const isCertain = error instanceof NotSent;
    await tell(ctx, isCertain
      ? { type: "unsent", error: error.message, ...(error.moderation && { moderation: error.moderation }) }
      : { type: "unclear", error: "The provider's answer got lost, so it may or may not be making this one.", ...(error instanceof Trouble && error.moderation && { moderation: error.moderation }) });
    return undefined;
  }
  try {
    await tell(ctx, { type: "accepted", providerJobId: id });
  } catch (error) {
    if (!(error instanceof Refused) || error.code !== "provider_job") throw error;
    await tell(ctx, { type: "unclear", error: "The provider gave this one the same number as another take." });
    return undefined;
  }
  return id;
}

async function follow(ctx: JobContext, provider: Provider, id: string, input: Input): Promise<void> {
  const end = await waitFor(ctx, provider, id);
  if (!end) {
    await tell(ctx, { type: "unclear", error: "The provider worked on this for an hour and never finished." });
    return;
  }
  const { chargedCenticredits: charged } = end;
  // Whatever it cost, the same thing is never sent there again without another yes.
  const refused = end.state !== "succeeded" && end.moderation && { moderation: end.moderation };
  if (charged === undefined) {
    const kept = end.state === "succeeded" ? await unlessRefused(() => keepUnsettled(ctx, provider, id, input)) : undefined;
    if (kept?.no) {
      await tell(ctx, { type: "unclear", error: `${kept.no.message} The provider's records don't show for certain what it cost.`, moderation: kept.no.moderation });
      return;
    }
    const assetId = kept?.is;
    const how = end.state === "succeeded" ? "It is finished and kept in the library" : end.why.replace(/\.$/, "");
    await tell(ctx, { type: "unclear", error: `${how}, but the provider's records don't show for certain what it cost.`, ...(assetId && { result: { assetId } }), ...refused });
    return;
  }
  if (end.state !== "succeeded") {
    await tell(ctx, { type: "settled", outcome: end.state, chargedCenticredits: charged, error: end.why, ...refused });
    return;
  }
  ctx.progress(undefined, "Bringing it home");
  const { is: made, no } = await unlessRefused(() => provider.fetch(id, ctx.folder, ctx.signal));
  if (no) {
    await tell(ctx, { type: "settled", outcome: "failed", chargedCenticredits: charged, error: no.message, moderation: no.moderation });
    return;
  }
  try {
    const assetId = await store(ctx, provider, made, input);
    await tell(ctx, { type: "settled", outcome: "succeeded", chargedCenticredits: charged, result: { assetId } });
  } catch (error) {
    if (!(error instanceof Refused) || error.status !== 422) throw error;
    const why = `The provider finished this one, but ALM couldn't keep it. ${error.message}`;
    await tell(ctx, { type: "settled", outcome: "failed", chargedCenticredits: charged, error: why });
  }
}

type Refusal = { message: string; moderation: Moderation };

/** Some say that a job is over, and only that their filter kept what came of it once somebody asks for the file. */
async function unlessRefused<T>(work: () => Promise<T>): Promise<{ is: T; no?: undefined } | { is?: undefined; no: Refusal }> {
  try {
    return { is: await work() };
  } catch (error) {
    if (!(error instanceof Trouble) || !error.moderation) throw error;
    return { no: { message: error.message, moderation: error.moderation } };
  }
}

/** Keeps what is finished while its cost waits for him. It is his either way. A take can be watched meanwhile. */
async function keepUnsettled(ctx: JobContext, provider: Provider, id: string, input: Input): Promise<string> {
  const assetId = await store(ctx, provider, await provider.fetch(id, ctx.folder, ctx.signal), input);
  if (!("takeId" in input)) return assetId;
  const take = { kind: "take", id: input.takeId, projectId: ctx.projectId } as const;
  await ctx.writes.edit("keep", take, "Kept a take whose cost is unclear", (now) => (now.assetId ? undefined : { assetId }));
  return assetId;
}

type End = Exclude<Standing, { state: "running" }>;

async function waitFor(ctx: JobContext, provider: Provider, id: string): Promise<End | undefined> {
  const started = performance.now();
  let heard = started;
  for (; ; await sleep(POLL_MS, undefined, { signal: ctx.signal })) {
    try {
      const now = await provider.poll(id, ctx.signal);
      heard = performance.now();
      if (now.state !== "running") return now;
      ctx.progress(now.fraction, now.message);
    } catch (error) {
      ctx.signal.throwIfAborted();
      if (performance.now() - heard > SILENCE_MS) throw error;
      log("could not ask about a job", { job: ctx.jobId, error: detail(error) });
    }
    if (performance.now() - started > LONGEST_MS && !(await provider.cancel(id))) return undefined;
  }
}

/** What the file is called in the library. */
async function nameOf({ library, projectId, signal }: JobContext, input: Subject): Promise<string> {
  if ("beatId" in input) return input.line.slice(0, 40).trim().replace(/\.$/, "") || "A voice";
  if ("title" in input) return input.title;
  if ("setId" in input) return `${(await library.find("set", input.setId, projectId, signal))?.data.name || "A place"}, empty`;
  const [shot, take] = await Promise.all([library.find("shot", input.shotId, projectId, signal), library.find("take", input.takeId, projectId, signal)]);
  // The shot may be gone by now. Then its own words are how he finds the take in the library.
  const title = shot ? shot.data.title : input.recipe.prompt.split(/[.\n]/)[0]?.trim().slice(0, 60);
  return `${title || "Shot"}, take ${take?.data.number ?? 1}`;
}

/**
 * Keeps what was made, with what is known about where it came from. ALM puts it in its place. `alsoFrom` is
 * for files that its recipe doesn't list, and stays with the file, so that every later check follows them.
 */
export async function store(ctx: JobContext, provider: Pick<Provider, "name">, made: Made, input: Subject, alsoFrom: readonly string[] = []): Promise<string> {
  const { library, files, projectId, signal } = ctx;
  const [project, title, sources, facts] = await Promise.all([
    projectId ? library.find("project", projectId, null, signal) : undefined,
    nameOf(ctx, input),
    Promise.all([...input.recipe.referenceAssetIds, ...alsoFrom].map((id) => library.find("asset", id, null, signal))),
    // The film is timed by its voices, so one has its length before it lands. It is paid for by now, so a
    // sound nobody can measure is kept all the same.
    "beatId" in input ? probe(made.path, { signal }).catch(() => undefined) : undefined,
  ]);
  // Only the director can say that a provider's terms allow a commercial. Until then nobody knows.
  const isConfirmed = ctx.confirmedProviders.has(provider.name);
  const own = isConfirmed ? made.rights : "unknown";
  const rightsNote = isConfirmed ? made.rightsNote : `${made.rightsNote} Nobody has confirmed that its terms allow a commercial.`;
  // A clip made from a borrowed picture is no freer than the picture.
  const rights = STRICTEST.find((one) => one === own || sources.some((source) => source?.data.rights === one)) ?? "unknown";
  // Neither is it for more people than anything it was made from.
  const workspace = sources.some((source) => source?.data.workspace === "private") ? "private" : (project?.data.workspace ?? "studio");
  const name = `${title}.${made.path.split(".").at(-1)}`;
  const assetId = await files.upload(
    made.path,
    { name, mime: made.mime, workspace, projectId, rights, origin: "generated", ...(alsoFrom.length > 0 && { madeFrom: [...alsoFrom] }) },
    ctx,
  );
  // One job can keep two files, such as an empty set and the scene in it.
  await ctx.writes.edit(`credit/${assetId}`, { kind: "asset", id: assetId, projectId: null }, "Said how a file was made", (asset) =>
    asset.rightsNote ? undefined : { rightsNote, ...(facts?.durationMs && { durationMs: facts.durationMs }) },
  );
  return assetId;
}

const STRICTEST = ["blocked", "unknown", "temp", "cleared"] as const;
