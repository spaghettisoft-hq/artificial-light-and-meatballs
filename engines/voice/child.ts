// Runs in its own process. The model stays loaded here, and a crash in it can't take the worker down.
import { env } from "@huggingface/transformers";
import { KokoroTTS } from "kokoro-js";
import { ensureModel, KOKORO, modelFolder } from "./model.ts";
import type { SpeakReply, SpeakRequest } from "./speaker.ts";

/** The most sounds Kokoro holds, with the marks at both ends. */
const MOST_TOKENS = 512;

const reply = (message: SpeakReply): void => void process.send?.(message);
// The model aborts when a process exits around it, and macOS files that as a crash. This doesn't.
process.on("disconnect", () => process.kill(process.pid, "SIGKILL"));
// Ctrl-C reaches the whole group. The parent decides when this ends.
process.on("SIGINT", () => undefined);

const tts = load();
tts.then(
  () => reply({ type: "ready" }),
  (error: unknown) => {
    reply({ type: "broken", message: error instanceof Error ? error.message : String(error) });
    process.exit(1);
  },
);

process.on("message", async ({ id, text, voice, speed }: SpeakRequest) => {
  try {
    const { audio, sampling_rate: rate } = await (await tts).generate(text, { voice: voice as "af_heart", speed });
    reply({ type: "spoken", id, samples: Float32Array.from(audio), rate });
  } catch (error) {
    if (error instanceof TooLong) reply({ type: "tooLong", id });
    else reply({ type: "failed", id, message: error instanceof Error ? error.message : String(error) });
  }
});

class TooLong extends Error {}

/** Kokoro drops every sound past its limit and says nothing. This says so instead. */
function refuseTooLong(model: KokoroTTS): void {
  const { tokenizer } = model;
  const count = (sounds: string): { input_ids: { dims: number[] } } => {
    const tokens = tokenizer(sounds, { truncation: false });
    if (tokens.input_ids.dims.at(-1) > MOST_TOKENS) throw new TooLong();
    return tokens;
  };
  // Calling it is the only thing the model does with its tokenizer.
  model.tokenizer = count as unknown as typeof tokenizer;
}

async function load(): Promise<KokoroTTS> {
  await ensureModel(KOKORO);
  env.allowRemoteModels = false;
  env.localModelPath = `${modelFolder()}/`;
  const model = await KokoroTTS.from_pretrained(KOKORO.name, { dtype: "fp32", device: "cpu" });
  refuseTooLong(model);
  // The first line is slower than the rest, so spend it on nothing.
  await model.generate("Ready.", { voice: "af_heart" });
  return model;
}
