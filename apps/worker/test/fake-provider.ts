import { createHash } from "node:crypto";
import { existsSync } from "node:fs";
import { mkdir, readdir, readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import { ffmpeg } from "../../../engines/tool.ts";
import { NotSent, type Order, type Provider } from "../src/providers/provider.ts";

/** Where a worker can die. Each happens once, so the next worker gets past it. */
export type Moment = "quoted" | "asked" | "sent" | "accepted" | "fetched";
export type Options = {
  name?: string;
  /** Its records. They outlive the worker, as a real provider's would. */
  folder: string;
  seconds?: number;
  /** Hears each moment of a job. A test kills the worker here. */
  at?: (moment: Moment, prompt: string) => void;
};

const kept = z.object({ at: z.number(), prompt: z.string(), model: z.string(), duration: z.number(), price: z.number(), picture: z.optional(z.string()), isStill: z.optional(z.boolean()) });
type Kept = z.infer<typeof kept>;

const STILLS = /image|soul|banana/;
const VOICES = /voice|speech/;

/**
 * A provider that costs nothing and misbehaves when the prompt asks for it: `[overcharge]`, `[lost]`,
 * `[refund]`, `[refuse]`, `[nsfw]`, `[fail]`, `[uncertain]`, `[short]`, `[still]` and `[slow]`. Its filter has `[refuse]` before it takes the job, and
 * `[nsfw]` once it is done.
 */
export function fakeProvider({ name = "higgsfield", folder, seconds = 0.2, at = () => undefined }: Options): Provider {
  const does = (prompt: string, what: string): boolean => prompt.includes(`[${what}]`);
  const read = async (id: string): Promise<Kept> => kept.parse(JSON.parse(await readFile(join(folder, `${id}.json`), "utf8")));
  const priceOf = ({ recipe }: Order): number => (recipe.model.startsWith("text2speech") ? 15 : STILLS.test(recipe.model) ? 75 : 150 * Number(recipe.params.duration ?? 5));

  return {
    name,
    async quote(order) {
      if (does(order.recipe.prompt, "no price")) throw new NotSent("The fake provider has no price for that.");
      at("quoted", order.recipe.prompt);
      return priceOf(order);
    },
    balance: () => Promise.resolve(125_000),
    async submit(order) {
      const { prompt, model, params } = order.recipe;
      at("asked", prompt);
      if (does(prompt, "refuse")) throw new NotSent("The content filter refused this one. Change the prompt or the picture.", { moderation: "content_policy" });
      const id = `fake-${crypto.randomUUID()}`;
      const picture = order.references.find(({ role }) => role !== "video_references" && role !== "audio_references")?.path;
      const record: Kept = { at: Date.now(), prompt, model, duration: does(prompt, "short") ? 1 : Number(params.duration ?? 5), price: priceOf(order), ...(picture && { picture }), ...(does(prompt, "still") && { isStill: true }) };
      await mkdir(folder, { recursive: true });
      await writeFile(join(folder, `${id}.json`), JSON.stringify(record));
      at("sent", prompt);
      if (does(prompt, "lost")) throw new Error("The connection dropped.");
      return id;
    },
    async poll(id) {
      const { at: since, prompt, price } = await read(id);
      at("accepted", prompt);
      const fraction = (Date.now() - since) / (seconds * (does(prompt, "slow") ? 15 : 1) * 1000);
      if (fraction < 1) return { state: "running", fraction, message: fraction < 0.15 ? "In line" : "Rendering" };
      if (does(prompt, "refund")) return { state: "refunded", chargedCenticredits: 0, why: "The provider couldn't finish this one. It gave the credits back." };
      if (does(prompt, "nsfw")) return { state: "refunded", chargedCenticredits: 0, moderation: "nsfw", why: "The content filter refused this one. It gave the credits back." };
      if (does(prompt, "fail")) return { state: "failed", chargedCenticredits: price, why: "The provider couldn't finish this one. It kept the credits." };
      if (does(prompt, "uncertain")) return { state: "succeeded" };
      return { state: "succeeded", chargedCenticredits: does(prompt, "overcharge") ? price * 2 : price };
    },
    async fetch(id, to) {
      const record = await read(id);
      if (VOICES.test(record.model)) {
        const path = join(to, "voice.mp3");
        await ffmpeg(["-f", "lavfi", "-i", `sine=frequency=${200 + (record.at % 200)}:duration=${record.duration}`, path]);
        return { path, mime: "audio/mpeg", rights: "cleared", rightsNote: `Said with ${record.model} by nobody, for nothing.` };
      }
      const isStill = STILLS.test(record.model);
      const path = join(to, isStill ? "take.png" : "take.mp4");
      await draw(record, id, path, isStill);
      at("fetched", record.prompt);
      return { path, mime: isStill ? "image/png" : "video/mp4", rights: "cleared", rightsNote: `Made with ${record.model} by nobody, for nothing.` };
    },
    cancel: () => Promise.resolve(false),
  };
}

/** How many jobs it holds with these words in the prompt. */
export async function submissions(folder: string, words: string): Promise<number> {
  const files = existsSync(folder) ? await readdir(folder) : [];
  const all = await Promise.all(files.map((file) => readFile(join(folder, file), "utf8")));
  return all.filter((text) => text.includes(words)).length;
}

/** The picture it was given, or a plain color, under a move of its own. So no two takes look the same. */
async function draw({ picture, duration, isStill: stands = false }: Kept, id: string, path: string, isStill: boolean): Promise<void> {
  const [a = 0, b = 0, c = 0] = createHash("sha256").update(id).digest();
  const input = picture ? ["-loop", "1", "-i", picture] : ["-f", "lavfi", "-i", `gradients=s=1280x720:c0=0x${hex(a / 3)}${hex(b / 3)}50:c1=0x${hex(c)}${hex(a)}${hex(b)}:speed=0.02`];
  const frames = isStill ? 1 : Math.round(duration * 24);
  const [fromLeft, fromTop] = [a % 2, b % 2];
  const zoom = stands ? "1.1" : `1+0.${10 + (c % 12)}*on/${frames}`;
  const move = `zoompan=z='${zoom}':x='(iw-iw/zoom)*${fromLeft}':y='(ih-ih/zoom)*${fromTop}':d=${picture ? frames : 1}:s=1280x720:fps=24`;
  const filter = `scale=1920:1080:force_original_aspect_ratio=increase,crop=1920:1080,${move},hue=h=${(a % 7) * 6 - 18}:s=${1 + (b % 5) / 10}`;
  await ffmpeg([...input, "-vf", filter, "-frames:v", String(frames), ...(isStill ? [] : ["-pix_fmt", "yuv420p", "-preset", "ultrafast", "-crf", "30"]), path]);
}

const hex = (value: number): string => Math.round(value).toString(16).padStart(2, "0");
