import type { Call as Tool } from "../elevenlabs.ts";
import { elevenlabs } from "../elevenlabs.ts";
import { type Keyed, keyed, paidFailure, standingOf, Trouble } from "../keyed.ts";
import { NotSent } from "../provider.ts";
import type { Access, Adapter, ProviderEntry } from "../types.ts";

/** Speaking a long line takes a while, and the answer only comes when it is done. */
const SPEAK_MS = 120_000;

export type Options = { speakMs?: number };

/** ElevenLabs over its HTTP API. What a line costs, and which one is ours, is decided in `../elevenlabs.ts`. */
export default function make({ id, label, billing, http }: ProviderEntry, { secret }: Access, { speakMs = SPEAK_MS }: Options = {}): Adapter {
  if (!http) throw new Error(`${label} has no address.`);
  const service = keyed({ label, baseUrl: http.baseUrl, secret, sign: (key) => ({ "xi-api-key": key }) });
  // The plan's own limit is the only one until the director can set a lower one.
  const speech = elevenlabs({ call: over(service, speakMs), mostCharacters: Number.POSITIVE_INFINITY });
  return {
    id,
    unit: billing.unit,
    probe: (signal) => standingOf(label, () => service.json("/user/subscription", { signal })),
    voice: { speech },
  };
}

type Input = { path?: Record<string, unknown>; query?: Record<string, unknown>; body?: unknown };

/** ElevenLabs' tools by the names `../elevenlabs.ts` uses. */
function over(service: Keyed, speakMs: number): Tool {
  const tools: Readonly<Record<string, (input: Input, signal?: AbortSignal) => Promise<unknown>>> = {
    // `fetch` asks this too, after the line is paid for, so only `submit` may turn a no here into a `NotSent`.
    "user.getUserSubscriptionInfo": (_input, signal) => service.json("/user/subscription", { signal }),
    // The one call that costs something. A sound that breaks off halfway was spoken and charged all the same.
    "textToSpeech.textToSpeechFull": ({ path, body }) =>
      service.file(`/text-to-speech/${segment(path?.voice_id, NotSent)}`, { method: "POST", json: body, timeoutMs: speakMs }).then(() => ({}), (error: unknown) => {
        throw paidFailure(error);
      }),
    "speechHistory.getSpeechHistory": ({ query }, signal) =>
      service.json(`/history?${new URLSearchParams(Object.entries(query ?? {}).map(([name, value]) => [name, String(value)]))}`, { signal }),
    "speechHistory.getSpeechHistoryItemById": ({ path }, signal) => service.json(`/history/${segment(path?.history_item_id)}`, { signal }),
    "speechHistory.getAudioFullFromSpeechHistoryItem": async ({ path }, signal) => {
      const { bytes, mime } = await service.file(`/history/${segment(path?.history_item_id)}/audio`, { signal });
      return { base64: bytes.toString("base64"), contentType: mime || "audio/mpeg" };
    },
  };
  return async (tool, input, signal) => {
    const run = tools[tool];
    if (!run) throw new Error(`Nothing here does ${tool}.`);
    return run(input, signal);
  };
}

/**
 * An id as a part of an address. Anything else could lead to another endpoint. Only a voice is asked for before the
 * line is spoken, so only there a wrong id is a `NotSent`.
 */
function segment(id: unknown, Failure: typeof NotSent | typeof Trouble = Trouble): string {
  if (typeof id !== "string" || !/^[\w-]{1,100}$/.test(id)) throw new Failure("That isn't an id ElevenLabs gives out.");
  return id;
}
