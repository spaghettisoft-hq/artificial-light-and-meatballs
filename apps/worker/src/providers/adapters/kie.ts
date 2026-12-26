import { open, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import { probe } from "../../../../../engines/media/probe.ts";
import { type Call, keyed, paidFailure, standingOf, Trouble } from "../keyed.ts";
import { moderationFrom } from "../moderation.ts";
import { checkRoles, type Made, NotSent, type Order, type Standing, toCenticredits } from "../provider.ts";
import { type Access, type Adapter, LOOPBACK, type ProviderEntry } from "../types.ts";

const credits = z.number().check(z.positive());
const count = z.int().check(z.positive());
const rates = z.record(z.string(), credits);

const endpoint = z.strictObject({
  /** What to call it, and what it is good for. */
  label: z.optional(z.string()),
  good: z.optional(z.string()),
  /** Kie's own name for the model. The id of the endpoint is ALM's, so that nobody else's model has the same. */
  model: z.string().check(z.minLength(1)),
  /** What a recipe may set, by Kie's names. The usual value is always sent, so Kie can't change what was quoted. */
  settings: z.record(
    z.string(),
    z.union([
      z.strictObject({ options: z.array(z.string()), usual: z.string() }),
      z.strictObject({ from: z.int(), to: z.int(), usual: z.int() }),
      z.strictObject({ usual: z.boolean() }),
    ]),
  ),
  /** What a recipe may not change, because the price depends on it. */
  fixed: z.optional(z.record(z.string(), z.unknown())),
  /** What a file can be used as, by Kie's word for it, and what kind of file that is. `isList` when Kie wants a list there, even of one. */
  files: z.record(z.string(), z.strictObject({ kind: z.enum(["image", "video"]), most: count, isNeeded: z.optional(z.boolean()), isList: z.optional(z.boolean()) })),
  /**
   * In Kie's credits, by resolution, and never less than what Kie asks. Some models also cost something for each second
   * of a clip they follow. An order is priced before anybody has measured the clip, so each clip counts as one of
   * `maxVideoReferenceSeconds`, at `videoReferenceRate` for a second, however short it is. A longer one isn't sent.
   */
  price: z.discriminatedUnion("per", [
    z.strictObject({ per: z.literal("second"), rates, videoReferenceRate: z.optional(credits), maxVideoReferenceSeconds: z.optional(count) })
      .check(z.refine((price) => (price.videoReferenceRate === undefined) === (price.maxVideoReferenceSeconds === undefined), "A rate for clips needs their longest length, and the other way round.")),
    z.strictObject({ per: z.literal("image"), rates }),
  ]),
});
type Endpoint = z.infer<typeof endpoint>;

/** `http.dialect` of the entry. */
const dialect = z.strictObject({ endpoints: z.record(z.string(), endpoint) });

/** Kie answers 200 to nearly everything, and says in `code` what it means. */
const envelope = z.object({ code: z.int(), msg: z.nullish(z.unknown()), data: z.nullish(z.unknown()) });
const balance = z.number().check(z.nonnegative());
const JOB = /^[\w-]{1,128}$/;
/** What Kie calls the number of a job, wherever it puts it. */
const JOB_KEY = /^(task|record)_?ids?$/i;
/** The same in an answer that isn't JSON, or was cut off, or has more JSON in a string. */
const JOB_IN_WORDS = /(task|record)_?ids?[\\"']*\s*[:=]\s*[\\"']*(?!null\b)[\w./-]/i;
const submitted = z.object({ taskId: z.string().check(z.regex(JOB)) });
const record = z.looseObject({ taskId: z.optional(z.string()), model: z.nullish(z.string()), state: z.string(), resultJson: z.nullish(z.unknown()), failMsg: z.nullish(z.unknown()), failCode: z.nullish(z.unknown()) });
const result = z.object({ resultUrls: z.array(z.string()).check(z.minLength(1)) });
/** Where a record says what a job cost. Kie documents the first. The others are there in case a model says it another way. */
const CHARGES = ["creditsConsumed", "consumeCredits", "costCredits", "creditCost"];

const SUBMIT_MS = 120_000;
/** A file travels inside the request, because one uploaded to Kie's storage is open to anybody with its link. */
const MOST_IMAGE_BYTES = 10_000_000;
const MOST_VIDEO_BYTES = 100_000_000;
const MOST_MADE_BYTES = 2_000_000_000;

export type Options = { submitMs?: number; mostImageBytes?: number; mostVideoBytes?: number; mostMadeBytes?: number };

/** How often a file may send ALM on to somewhere else. */
const MOST_HOPS = 5;

/** Pictures and clips from Kie AI, through its one queue for every model. The amounts are its credits. */
export default function make(
  { id, label, billing, http }: ProviderEntry,
  { secret }: Access,
  { submitMs = SUBMIT_MS, mostImageBytes = MOST_IMAGE_BYTES, mostVideoBytes = MOST_VIDEO_BYTES, mostMadeBytes = MOST_MADE_BYTES }: Options = {},
): Adapter {
  if (!http) throw new Error(`${label} has no address.`);
  const { endpoints } = dialect.parse(http.dialect);
  const kie = keyed({ label, baseUrl: http.baseUrl, secret, sign: (key) => ({ authorization: `Bearer ${key}` }) });
  const isHere = LOOPBACK.has(new URL(http.baseUrl).hostname);
  const unreadable = (): Trouble => new Trouble(`${label} answered with something ALM can't read.`);

  /**
   * What is in the envelope. Kie may say no with the status or with the `code` in a 200, and both have to be a no that
   * ALM knows before it counts as one. An answer that names a job isn't a refusal, whatever else it says, because then
   * Kie may be making it.
   */
  async function ask(path: string, call?: Call): Promise<unknown> {
    const { status, said: answer } = await kie.answer(path, { ...call, anyStatus: true });
    const said = envelope.safeParse(answer).data;
    const isTaken = status >= 200 && status < 300;
    if (isTaken && !said) throw unreadable();
    if (isTaken && said?.code === 200) return said.data;
    // The status is what the network says, and the code what Kie says. The one that isn't fine is the one to tell.
    const code = isTaken && said ? said.code : status;
    const isCertain = REFUSALS.has(code) && (said === undefined || REFUSALS.has(said.code)) && !namesJob(answer);
    if (code === 401) throw new Trouble(`${label} doesn't accept this API key.`, { status: code, isCertain });
    const words = typeof said?.msg === "string" ? kie.clean(said.msg) : "";
    const told = isCertain ? `${label} refused this` : `${label} had a problem`;
    const moderation = [400, 403, 422].includes(code) ? moderationFrom(answer) : undefined;
    throw new Trouble(words ? `${told}: ${words}.` : `${told} and answered ${code}.`, { status: code, isCertain, moderation });
  }

  /** What is left on the account. It costs nothing to ask. */
  async function left(signal: AbortSignal): Promise<number> {
    const said = balance.safeParse(await ask("/api/v1/chat/credit", { signal }));
    if (!said.success) throw unreadable();
    return toCenticredits(said.data);
  }

  function read({ recipe, references }: Order): { model: Endpoint; input: Record<string, unknown>; clips: Order["references"]; centicredits: number } {
    const model = Object.hasOwn(endpoints, recipe.model) ? endpoints[recipe.model] : undefined;
    if (!model) throw new NotSent(`ALM doesn't know the model ${recipe.model} at ${label}. Choose another one.`);
    const name = model.label ?? recipe.model;
    checkRoles({ recipe, references });
    // Letter for letter as it was priced and approved.
    const { prompt } = recipe;
    if (!prompt.trim()) throw new NotSent("There is no prompt to send.");
    const input: Record<string, unknown> = { ...model.fixed, prompt };
    for (const [key, setting] of Object.entries(model.settings)) {
      const value = recipe.params[key] ?? setting.usual;
      if (!isAllowed(value, setting)) throw new NotSent(`This recipe has a value ALM doesn't send: ${key}.`);
      input[key] = value;
    }
    for (const key of Object.keys(recipe.params)) {
      if (key !== "roles" && !Object.hasOwn(model.settings, key)) throw new NotSent(`This recipe has a setting ALM doesn't send: ${key}.`);
    }
    for (const { role } of references) if (!Object.hasOwn(model.files, role)) throw new NotSent(`${name} can't use a file as ${role}.`);
    for (const [role, { most, isNeeded }] of Object.entries(model.files)) {
      const there = references.filter((one) => one.role === role).length;
      if (isNeeded && there === 0) throw new NotSent(`${name} needs a file as ${role}.`);
      if (there > most) throw new NotSent(`${name} takes at most ${most} as ${role}.`);
    }
    const clips = references.filter(({ role }) => model.files[role]?.kind === "video");
    return { model, input, clips, centicredits: toCenticredits(costOf(model.price, input, clips.length)) };
  }

  /** What an order costs, once it is sure that no clip is longer than what is counted for it. */
  async function priceOf(order: Order, signal?: AbortSignal): Promise<ReturnType<typeof read>> {
    const found = read(order);
    const { price } = found.model;
    const longest = price.per === "second" ? price.maxVideoReferenceSeconds : undefined;
    if (longest === undefined) return found;
    for (const { path } of found.clips) {
      const { durationMs } = await probe(path, signal && { signal }).catch(() => {
        signal?.throwIfAborted();
        return { durationMs: undefined };
      });
      if (durationMs === undefined) throw new NotSent(`Nobody can say how long one of the clips is, and ${label} charges for its length.`);
      if (durationMs > longest * 1000) throw new NotSent(`${label} charges for the length of a clip to follow, so it can be ${longest} seconds at most. Use a shorter one.`);
    }
    return found;
  }

  /** The files, each under the name of what it is used as. */
  async function filesOf({ references }: Order, { files }: Endpoint): Promise<Record<string, string | string[]>> {
    const sent: Record<string, string | string[]> = {};
    for (const { path, role } of references) {
      const kind = files[role]?.kind;
      const mime = Object.keys(EXTENSIONS).find((one) => EXTENSIONS[one] === extensionOf(path));
      if (!mime?.startsWith(`${kind}/`)) throw new NotSent(`${label} needs a ${kind === "video" ? "clip" : "picture"} as ${role}, and this file isn't one it can use.`);
      if ((await stat(path)).size > (kind === "video" ? mostVideoBytes : mostImageBytes)) throw new NotSent(`A ${kind === "video" ? "clip" : "picture"} is too big to send to ${label}.`);
      const file = `data:${mime};base64,${(await readFile(path)).toString("base64")}`;
      sent[role] = files[role]?.isList ? [...(sent[role] ?? []), file] : file;
    }
    return sent;
  }

  async function submit(order: Order): Promise<string> {
    const { model, input } = await priceOf(order);
    const files = await filesOf(order, model).catch((error: unknown) => {
      throw error instanceof NotSent ? error : new NotSent(`The files for this one couldn't be read, so nothing went to ${label}.`);
    });
    const answer = await ask("/api/v1/jobs/createTask", { method: "POST", json: { model: model.model, input: { ...input, ...files } }, timeoutMs: submitMs }).catch((error: unknown) => {
      throw paidFailure(error);
    });
    const taken = submitted.safeParse(answer);
    if (!taken.success) throw new Trouble(`${label} took the job but didn't say which one it is.`);
    return taken.data.taskId;
  }

  async function recordOf(job: string, signal: AbortSignal): Promise<z.infer<typeof record>> {
    if (!JOB.test(job)) throw new Error(`That isn't a job at ${label}.`);
    const said = record.safeParse(await ask(`/api/v1/jobs/recordInfo?taskId=${encodeURIComponent(job)}`, { signal }));
    if (!said.success) throw unreadable();
    if (said.data.taskId !== undefined && said.data.taskId !== job) throw new Trouble(`${label} answered about another job.`);
    return said.data;
  }

  async function poll(job: string, signal: AbortSignal): Promise<Standing> {
    const said = await recordOf(job, signal);
    const charged = chargeOf(said);
    switch (said.state) {
      case "waiting":
      case "queuing":
        return { state: "running", message: `In line at ${label}` };
      case "generating":
      case "processing":
        return { state: "running", message: `Rendering at ${label}` };
      case "success":
        return { state: "succeeded", ...charged };
      case "fail":
      case "failed": {
        const words = typeof said.failMsg === "string" ? kie.clean(said.failMsg) : "";
        const moderation = moderationFrom({ failCode: said.failCode, failMsg: said.failMsg });
        if (moderation) return { state: "failed", moderation, why: `${label}'s safety filter turned this one down${words && `: ${words}`}. Change the prompt or the picture.`, ...charged };
        return { state: "failed", why: `${label} couldn't finish this one${words && `: ${words}`}.`, ...charged };
      }
      default:
        throw new Trouble(`${label} says something about this job that ALM doesn't know.`);
    }
  }

  /** Whether ALM opens it: anything over https, and plain http only from a fake on this machine. */
  const mayOpen = (url: URL | null): url is URL => url !== null && (url.protocol === "https:" || (isHere && url.protocol === "http:" && LOOPBACK.has(url.hostname)));

  /** Opens somebody else's server, which gets no key. It may send ALM on, and each address is looked at before it is opened. */
  async function openFile(first: URL, signal: AbortSignal): Promise<Response> {
    let url = first;
    for (let hops = 0; hops <= MOST_HOPS; hops++) {
      const response = await fetch(url, { signal, redirect: "manual" });
      if (!REDIRECTS.has(response.status)) return response;
      await response.body?.cancel();
      const location = response.headers.get("location");
      const next = location === null ? null : URL.parse(location, url);
      if (!mayOpen(next)) throw new Trouble(`${label} gave an address ALM won't open.`);
      url = next;
    }
    throw new Trouble(`${label}'s file is always somewhere else.`);
  }

  async function bringHome(job: string, folder: string, signal: AbortSignal): Promise<Made> {
    const { state, resultJson, model } = await recordOf(job, signal);
    if (state !== "success") throw new Trouble(`${label} hasn't finished this one.`);
    const address = firstOf(resultJson);
    if (!address) throw new Trouble(`${label} finished without a file.`);
    const url = URL.parse(address);
    if (!mayOpen(url)) throw new Trouble(`${label} gave an address ALM won't open.`);
    const response = await openFile(url, signal);
    const { body, headers } = response;
    const refuse = async (why: string): Promise<never> => {
      await body?.cancel();
      throw new Trouble(why);
    };
    const tooBig = `${label}'s file is too big to keep.`;
    if (!response.ok || !body) return refuse(`${label}'s file answered ${response.status}.`);
    const mime = mimeOf(headers.get("content-type"), url.pathname);
    if (!mime) return refuse(`${label} sent a kind of file ALM doesn't know.`);
    if (Number(headers.get("content-length")) > mostMadeBytes) return refuse(tooBig);
    const path = join(folder, `take.${EXTENSIONS[mime]}`);
    try {
      // Closed before anything removes it. A stream may still be opening its file by then, and would make it again.
      const file = await open(path, "w");
      try {
        let size = 0;
        for await (const part of body) {
          size += part.length;
          if (size > mostMadeBytes) throw new Trouble(tooBig);
          await file.writeFile(part);
        }
      } finally {
        await file.close();
      }
    } catch (error) {
      await rm(path, { force: true });
      throw error;
    }
    const known = Object.values(endpoints).find((one) => one.model === model);
    return { path, mime, rights: "cleared", rightsNote: known ? `Made with ${known.label ?? known.model} on ${label}.` : `Made on ${label}.` };
  }

  return {
    id,
    unit: billing.unit,
    probe: (signal) => standingOf(label, () => left(signal)),
    media: {
      name: id,
      makes: ["draw", "video"],
      quote: async (order, signal) => (await priceOf(order, signal)).centicredits,
      balance: left,
      submit,
      poll,
      fetch: bringHome,
      // Kie has no way to stop a job, so it may still finish and cost.
      cancel: () => Promise.resolve(false),
    },
  };
}

/**
 * Each status and each `code` that says for certain that Kie never took a job. 430, 433 and 455 are its own, such as
 * 433 for a key that reached its limit. Whatever isn't here may come after Kie took one, so nobody knows.
 */
const REFUSALS: ReadonlySet<number> = new Set([400, 401, 402, 403, 404, 410, 413, 422, 429, 430, 433, 455]);
const REDIRECTS: ReadonlySet<number> = new Set([301, 302, 303, 307, 308]);

/** Whether an answer has the number of a job in it anywhere, also one that ALM couldn't use. */
function namesJob(answer: unknown): boolean {
  if (typeof answer === "string") return JOB_IN_WORDS.test(answer);
  if (typeof answer !== "object" || answer === null) return false;
  return Object.entries(answer).some(([key, inside]) => (JOB_KEY.test(key) && inside !== null && inside !== "") || namesJob(inside));
}

/** What an order costs, in credits. Each clip to follow counts in full, as `price` says. */
function costOf(price: Endpoint["price"], input: Record<string, unknown>, clips: number): number {
  const resolution = String(input.resolution);
  const rate = Object.hasOwn(price.rates, resolution) ? price.rates[resolution] : undefined;
  const many = price.per === "second" ? input.duration : 1;
  if (rate === undefined || typeof many !== "number") throw new NotSent(`Nobody knows what ${resolution} costs.`);
  const { videoReferenceRate = 0, maxVideoReferenceSeconds = 0 } = price.per === "second" ? price : {};
  return many * rate + videoReferenceRate * maxVideoReferenceSeconds * clips;
}

/** What Kie's record says a job cost. Nothing when it doesn't say, because ALM never guesses. */
function chargeOf(said: Record<string, unknown>): { chargedCenticredits?: number } {
  const cost = CHARGES.map((name) => said[name]).find((one) => one !== undefined && one !== null);
  return typeof cost === "number" && Number.isFinite(cost) && cost >= 0 ? { chargedCenticredits: toCenticredits(cost) } : {};
}

/** The first file in `resultJson`, which is JSON inside JSON. */
function firstOf(resultJson: unknown): string | undefined {
  try {
    const said = result.safeParse(typeof resultJson === "string" ? JSON.parse(resultJson) : resultJson);
    return said.data?.resultUrls[0];
  } catch {
    return undefined;
  }
}

function isAllowed(value: unknown, setting: Endpoint["settings"][string]): boolean {
  if ("options" in setting) return typeof value === "string" && setting.options.includes(value);
  if ("from" in setting) return Number.isInteger(value) && Number(value) >= setting.from && Number(value) <= setting.to;
  return typeof value === "boolean";
}

const EXTENSIONS: Readonly<Record<string, string>> = {
  "video/mp4": "mp4", "video/quicktime": "mov", "video/webm": "webm", "image/png": "png", "image/jpeg": "jpg", "image/webp": "webp",
};

function extensionOf(path: string): string {
  const found = path.split(".").at(-1)?.toLowerCase() ?? "";
  return found === "jpeg" ? "jpg" : found;
}

/** What kind of file it is. Its name only counts when the server doesn't say. */
function mimeOf(header: string | null, path: string): string | undefined {
  const said = header?.split(";")[0]?.trim().toLowerCase() ?? "";
  if (Object.hasOwn(EXTENSIONS, said)) return said;
  return ["", "application/octet-stream", "binary/octet-stream"].includes(said) ? Object.keys(EXTENSIONS).find((one) => EXTENSIONS[one] === extensionOf(path)) : undefined;
}
