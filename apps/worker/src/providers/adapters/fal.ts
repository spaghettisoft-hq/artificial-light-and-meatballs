import { open, readFile, rm, stat } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import { keyed, paidFailure, standingOf, Trouble } from "../keyed.ts";
import { moderationFrom } from "../moderation.ts";
import { type Made, NotSent, type Order, type Standing, toCenticredits } from "../provider.ts";
import { type Access, type Adapter, LOOPBACK, type ProviderEntry } from "../types.ts";

const dollars = z.number().check(z.positive());
const count = z.int().check(z.positive());
const byResolution = z.record(z.string(), dollars);

const endpoint = z.strictObject({
  /** What a recipe may set, by fal's own names. The usual value is always sent, so fal can't change what was quoted. */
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
  /** What a file can be used as. `isList` when fal wants a list there, even of one. */
  files: z.record(z.string(), z.strictObject({ most: count, isNeeded: z.optional(z.boolean()), isList: z.optional(z.boolean()) })),
  /** In dollars, as fal's page for the model says. */
  price: z.discriminatedUnion("per", [
    z.strictObject({ per: z.literal("second"), rates: byResolution, hdrRates: byResolution }),
    /** `thoughtTokens` and `fileTokens` are allowances, because fal only counts them afterwards. */
    z.strictObject({ per: z.literal("token"), inputPerMillion: dollars, textPerMillion: dollars, imagePerMillion: dollars, imageTokens: z.record(z.string(), count), thoughtTokens: count, fileTokens: count }),
  ]),
});
type Endpoint = z.infer<typeof endpoint>;

/** `http.dialect` of the entry. `platformUrl` has the prices and the bills, which the queue doesn't. */
const dialect = z.strictObject({ platformUrl: z.string(), endpoints: z.record(z.string(), endpoint) });

const requestId = z.string().check(z.regex(/^[\w-]{1,100}$/));
const submitted = z.object({ request_id: requestId });
const status = z.object({ status: z.string(), error: z.nullish(z.unknown()), error_type: z.nullish(z.unknown()) });
const cancelled = z.object({ status: z.string() });
const output = z.object({ url: z.string(), content_type: z.nullish(z.string()) });
const result = z.object({ video: z.nullish(output), images: z.nullish(z.array(output)) });
const bills = z.object({ billing_events: z.array(z.object({ request_id: z.string(), cost_total: z.number().check(z.nonnegative()) })), has_more: z.boolean() });

/** ALM's id for a job, which is its address in the queue: the owner, the app and fal's id for the request. */
const JOB = /^([\w.-]*\w[\w.-]*\/[\w.-]*\w[\w.-]*)\/requests\/([\w-]{1,100})$/;

const SUBMIT_MS = 120_000;
/** A file travels inside the request, because one uploaded to fal's CDN is open to anybody with its link. */
const MOST_SENT_BYTES = 10_000_000;
/** Half a minute in 4K and HDR stays well below. */
const MOST_MADE_BYTES = 2_000_000_000;
/** A bill can be a little later than the job. */
const BILL_PATIENCE_MS = 60_000;

export type Options = { submitMs?: number; mostMadeBytes?: number; now?: () => number };

/** Pictures and clips from fal.ai, through its queue. The amounts are US cents. */
export default function make({ id, label, billing, http }: ProviderEntry, { secret }: Access, { submitMs = SUBMIT_MS, mostMadeBytes = MOST_MADE_BYTES, now = Date.now }: Options = {}): Adapter {
  if (!http) throw new Error(`${label} has no address.`);
  const { platformUrl, endpoints } = dialect.parse(http.dialect);
  const sign = (key: string) => ({ authorization: `Key ${key}` });
  const queue = keyed({ label, baseUrl: http.baseUrl, secret, sign });
  const platform = keyed({ label, baseUrl: platformUrl, secret, sign });
  const isHere = LOOPBACK.has(new URL(http.baseUrl).hostname);
  /** When this worker first saw a job over, for how long its bill may still take. */
  const overSince = new Map<string, number>();
  /** Jobs fal took out of its queue before they began. */
  const stopped = new Set<string>();

  function read({ recipe, references }: Order): { path: string; input: Record<string, unknown>; cents: number } {
    const model = Object.hasOwn(endpoints, recipe.model) ? endpoints[recipe.model] : undefined;
    if (!model) throw new NotSent(`ALM doesn't know the model ${recipe.model} at ${label}. Choose another one.`);
    // Letter for letter as it was priced and approved.
    const { prompt } = recipe;
    if (!prompt.trim()) throw new NotSent("There is no prompt to send.");
    const input: Record<string, unknown> = { ...model.fixed, prompt };
    for (const [name, setting] of Object.entries(model.settings)) {
      const value = recipe.params[name] ?? setting.usual;
      if (!isAllowed(value, setting)) throw new NotSent(`This recipe has a value ALM doesn't send: ${name}.`);
      input[name] = value;
    }
    for (const name of Object.keys(recipe.params)) {
      if (name !== "roles" && !Object.hasOwn(model.settings, name)) throw new NotSent(`This recipe has a setting ALM doesn't send: ${name}.`);
    }
    for (const { role } of references) if (!Object.hasOwn(model.files, role)) throw new NotSent(`${recipe.model} can't use a file as ${role}.`);
    for (const [role, { most, isNeeded }] of Object.entries(model.files)) {
      const there = references.filter((one) => one.role === role).length;
      if (isNeeded && there === 0) throw new NotSent(`${recipe.model} needs a picture as ${role}.`);
      if (there > most) throw new NotSent(`${recipe.model} takes at most ${most} as ${role}.`);
    }
    return { path: `/${recipe.model}`, input, cents: toCenticredits(costOf(model.price, input, references.length)) };
  }

  /** The files as fal takes them, each under the name of what it is used as. */
  async function filesOf({ recipe, references }: Order): Promise<Record<string, string | string[]>> {
    const sent: Record<string, string | string[]> = {};
    for (const { path, role } of references) {
      const mime = Object.keys(EXTENSIONS).find((one) => EXTENSIONS[one] === extensionOf(path));
      if (!mime?.startsWith("image/")) throw new NotSent(`${label} can't use that kind of file.`);
      if ((await stat(path)).size > MOST_SENT_BYTES) throw new NotSent(`A picture is too big to send to ${label}.`);
      const file = `data:${mime};base64,${(await readFile(path)).toString("base64")}`;
      const before = sent[role];
      sent[role] = endpoints[recipe.model]?.files[role]?.isList ? [...(before ?? []), file] : file;
    }
    return sent;
  }

  /** What fal's own records say it charged. Nothing when they don't say, or this key may not read them. */
  async function billFor(request: string, signal: AbortSignal): Promise<number | "none" | "secret"> {
    try {
      const { billing_events: events, has_more } = bills.parse(await platform.json(`/models/billing-events?request_id=${request}`, { signal }));
      if (events.length === 0 || has_more || events.some((one) => one.request_id !== request)) return "none";
      return toCenticredits(events.reduce((sum, { cost_total }) => sum + cost_total, 0));
    } catch (error) {
      signal.throwIfAborted();
      return error instanceof Trouble && (error.status === 401 || error.status === 403) ? "secret" : "none";
    }
  }

  async function poll(job: string, signal: AbortSignal): Promise<Standing> {
    const { path, request } = jobOf(job);
    if (stopped.has(job)) return { state: "failed", why: `${label} stopped this one before it began.`, chargedCenticredits: 0 };
    const said = status.parse(await queue.json(`${path}/status`, { signal }));
    if (said.status === "IN_QUEUE") return { state: "running", message: `In line at ${label}` };
    if (said.status === "IN_PROGRESS") return { state: "running", message: `Rendering at ${label}` };
    if (said.status !== "COMPLETED" && said.status !== "FAILED") throw new Trouble(`${label} says something about this job that ALM doesn't know.`);

    if (!overSince.has(job)) overSince.set(job, now());
    const bill = await billFor(request, signal);
    if (bill === "none" && now() - (overSince.get(job) ?? 0) < BILL_PATIENCE_MS) return { state: "running", message: "Checking what it cost" };
    const charged = typeof bill === "number" && { chargedCenticredits: bill };
    if (said.status === "COMPLETED" && !said.error && !said.error_type) return { state: "succeeded", ...charged };
    const words = typeof said.error === "string" ? queue.clean(said.error) : "";
    const moderation = moderationFrom({ error: said.error, error_type: said.error_type });
    if (moderation) return { state: "failed", moderation, why: `${label}'s safety filter turned this one down${words && `: ${words}`}. Change the prompt or the picture.`, ...charged };
    return { state: "failed", why: `${label} couldn't finish this one${words && `: ${words}`}.`, ...charged };
  }

  async function bringHome(job: string, folder: string, signal: AbortSignal): Promise<Made> {
    const { path: address, app } = jobOf(job);
    const { video, images } = result.parse(await queue.json(address, { signal }));
    const made = video ?? images?.[0];
    if (!made) throw new Trouble(`${label} finished without a file.`);
    const url = URL.parse(made.url);
    if (!url || (url.protocol !== "https:" && !(isHere && url.protocol === "http:" && LOOPBACK.has(url.hostname)))) throw new Trouble(`${label} gave an address ALM won't open.`);
    // Somebody else's server. It gets no key.
    const response = await fetch(url, { signal });
    if (!response.ok || !response.body) throw new Trouble(`${label}'s file answered ${response.status}.`);
    const mime = mimeOf(response.headers.get("content-type"), made.content_type, url.pathname);
    const tooBig = (): Trouble => new Trouble(`${label}'s file is too big to keep.`);
    if (Number(response.headers.get("content-length")) > mostMadeBytes) {
      await response.body.cancel();
      throw tooBig();
    }
    const path = join(folder, `take.${EXTENSIONS[mime]}`);
    try {
      // Closed before anything removes it. A stream may still be opening its file by then, and would make it again.
      const file = await open(path, "w");
      try {
        let size = 0;
        for await (const part of response.body) {
          size += part.length;
          if (size > mostMadeBytes) throw tooBig();
          await file.writeFile(part);
        }
      } finally {
        await file.close();
      }
    } catch (error) {
      await rm(path, { force: true });
      throw error;
    }
    return { path, mime, rights: "cleared", rightsNote: `Made with ${app} on ${label}.` };
  }

  return {
    id,
    unit: billing.unit,
    // Any key may ask for a price, and it costs nothing.
    probe: (signal) => standingOf(label, () => platform.json(`/models/pricing?endpoint_id=${encodeURIComponent(Object.keys(endpoints)[0] ?? "")}`, { signal })),
    media: {
      name: id,
      makes: ["draw", "video"],
      quote: async (order) => read(order).cents,
      async submit(order) {
        const { path, input } = read(order);
        const files = await filesOf(order).catch((error: unknown) => {
          throw error instanceof NotSent ? error : new NotSent(`The pictures for this one couldn't be read, so nothing went to ${label}.`);
        });
        const answer = await queue.json(path, { method: "POST", json: { ...input, ...files }, timeoutMs: submitMs }).catch((error: unknown) => {
          throw paidFailure(error);
        });
        const taken = submitted.safeParse(answer);
        if (!taken.success) throw new Trouble(`${label} took the job but didn't say which one it is.`);
        // Its address has only the owner and the app. The rest of the model's name would be a 405.
        return `${path.split("/").slice(1, 3).join("/")}/requests/${taken.data.request_id}`;
      },
      poll,
      fetch: bringHome,
      async cancel(job) {
        try {
          // Only a job that was still in line is sure to be gone. One that has begun may finish and cost, and a 202 only
          // says that fal heard the question, whatever its words are.
          const { status: code, said } = await queue.answer(`${jobOf(job).path}/cancel`, { method: "PUT" });
          const isGone = code === 200 && cancelled.parse(said).status === "OK";
          if (isGone) stopped.add(job);
          return isGone;
        } catch {
          return false;
        }
      },
    },
  };
}

function jobOf(job: string): { path: string; app: string; request: string } {
  const [, app, request] = JOB.exec(job) ?? [];
  if (!app || !request) throw new Error("That isn't a job at fal.ai.");
  return { path: `/${job}`, app, request };
}

/** What an order costs, in dollars. For a model that counts tokens it is an estimate on the high side. */
function costOf(price: Endpoint["price"], input: Record<string, unknown>, files: number): number {
  const resolution = String(input.resolution);
  if (price.per === "second") {
    const rate = price.rates[resolution];
    const hdr = input.hdr === true ? price.hdrRates[resolution] : 0;
    if (rate === undefined) throw new NotSent(`Nobody knows what ${resolution} costs.`);
    if (hdr === undefined) throw new NotSent(`There is no HDR in ${resolution}.`);
    return Number(input.duration) * (rate + hdr);
  }
  const image = price.imageTokens[resolution];
  if (image === undefined) throw new NotSent(`Nobody knows what ${resolution} costs.`);
  // No token is shorter than a byte.
  const asked = Buffer.byteLength(String(input.prompt)) + files * price.fileTokens;
  return (asked * price.inputPerMillion + price.thoughtTokens * price.textPerMillion + image * price.imagePerMillion) / 1_000_000;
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

function mimeOf(header: string | null, told: string | null | undefined, path: string): string {
  const said = [header, told].map((one) => one?.split(";")[0]?.trim() ?? "");
  const found = [...said, ...Object.keys(EXTENSIONS).filter((one) => EXTENSIONS[one] === extensionOf(path))].find((one) => Object.hasOwn(EXTENSIONS, one));
  if (!found) throw new Trouble("fal.ai sent a kind of file ALM doesn't know.");
  return found;
}
