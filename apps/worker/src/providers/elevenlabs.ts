import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import * as z from "zod/mini";
import { JobError } from "../job.ts";
import { NotSent, type Order, type Provider, toCenticredits } from "./provider.ts";

/** Calls one of ElevenLabs' tools, such as `user.getUserSubscriptionInfo`, and returns its answer. */
export type Call = (tool: string, input: Record<string, unknown>, signal?: AbortSignal) => Promise<unknown>;

const plan = z.object({ tier: z.string(), character_count: z.number(), character_limit: z.number() });
const item = z.object({
  history_item_id: z.string(),
  date_unix: z.number(),
  voice_id: z.nullish(z.string()),
  text: z.nullish(z.string()),
  character_count_change_from: z.number(),
  character_count_change_to: z.number(),
});
const past = z.object({ history: z.array(item) });
const sound = z.object({ base64: z.string(), contentType: z.string() });
const settings = z.object({ voice_id: z.string(), speed: z._default(z.number(), 1) });

/** The clocks of the two machines may differ by this much. */
const CLOCK_SLACK_SECONDS = 30;

export type Options = {
  call: Call;
  /** The most characters ALM may use in a month, whatever the plan allows. */
  mostCharacters: number;
  now?: () => number;
};

/**
 * Voices from ElevenLabs. One character is one credit. It is not switched on: see "Providers" in the
 * worker's README. Its history is its ledger, so every line is found again there, with its real cost.
 */
export function elevenlabs({ call, mostCharacters, now = Date.now }: Options): Provider {
  const readPlan = async (signal?: AbortSignal) => plan.parse(await call("user.getUserSubscriptionInfo", {}, signal));

  function read({ recipe }: Order): { text: string; voice: z.infer<typeof settings> } {
    const voice = settings.safeParse(recipe.params);
    if (!voice.success) throw new NotSent("This line has no ElevenLabs voice.");
    return { text: recipe.prompt.trim(), voice: voice.data };
  }

  async function lengthOf(order: Order, signal?: AbortSignal): Promise<number> {
    const { text } = read(order);
    if (!text) throw new NotSent("There is nothing to say in that line.");
    const { character_count: used, character_limit: limit } = await readPlan(signal);
    const left = Math.min(limit, mostCharacters) - used;
    if (text.length > left) {
      throw new NotSent(`That line is ${text.length} characters, and ${Math.max(0, left)} are left at ElevenLabs this month.`);
    }
    return text.length;
  }

  async function find(id: string, signal?: AbortSignal) {
    return item.parse(await call("speechHistory.getSpeechHistoryItemById", { path: { history_item_id: id } }, signal));
  }

  return {
    name: "elevenlabs",
    quote: async (order, signal) => toCenticredits(await lengthOf(order, signal)),
    async submit(order) {
      const { text, voice } = read(order);
      // The plan may have changed since the quote, and only this check stands between a loop and the limit.
      await lengthOf(order).catch((error: unknown) => {
        throw error instanceof NotSent ? error : new NotSent(error instanceof JobError ? error.message : "ElevenLabs can't be reached.", { cause: error });
      });
      const since = Math.floor(now() / 1000) - CLOCK_SLACK_SECONDS;
      const body = { text, model_id: order.recipe.model, voice_settings: { speed: voice.speed } };
      await call("textToSpeech.textToSpeechFull", { path: { voice_id: voice.voice_id }, body });
      const { history } = past.parse(await call("speechHistory.getSpeechHistory", { query: { voice_id: voice.voice_id, date_after_unix: since } }));
      const ours = history.filter((one) => one.text === text);
      const [made] = ours;
      if (!made || ours.length > 1) throw new Error("ElevenLabs spoke the line, but its history doesn't say which one is ours.");
      return made.history_item_id;
    },
    async poll(id, signal) {
      const { character_count_change_from: before, character_count_change_to: after } = await find(id, signal);
      return { state: "succeeded", chargedCenticredits: toCenticredits(Math.abs(after - before)) };
    },
    async fetch(id, folder, signal) {
      const [{ base64, contentType }, { tier }] = await Promise.all([
        call("speechHistory.getAudioFullFromSpeechHistoryItem", { path: { history_item_id: id } }, signal).then((said) => sound.parse(said)),
        readPlan(signal),
      ]);
      const path = join(folder, "voice.mp3");
      await writeFile(path, Buffer.from(base64, "base64"));
      const isFree = tier === "free";
      const rightsNote = isFree ? "ElevenLabs' free plan. Not for commercial use." : `ElevenLabs, on the ${tier} plan.`;
      return { path, mime: contentType, rights: isFree ? "temp" : "cleared", rightsNote };
    },
    cancel: () => Promise.resolve(false),
  };
}
