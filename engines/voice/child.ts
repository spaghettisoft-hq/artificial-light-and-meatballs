// Runs in its own process. The model stays loaded here, and a crash in it can't take the worker down.
import { endOwnGroup } from "../process.ts";
import type { TtsAdapterName } from "../tools/catalog.ts";
import { type Plan, TooLong, type TtsAdapter, ttsAdapter } from "./adapter.ts";
import type { SpeakReply, SpeakRequest } from "./speaker.ts";

const reply = (message: SpeakReply): void => void process.send?.(message);
// The model aborts when a process exits around it, and macOS files that as a crash. This doesn't, and it takes along what an adapter started.
process.on("disconnect", endOwnGroup);
// Ctrl-C reaches the whole group. The parent decides when this ends.
process.on("SIGINT", () => undefined);

const voice = load();
voice.then(
  () => reply({ type: "ready" }),
  (error: unknown) => {
    reply({ type: "broken", message: error instanceof Error ? error.message : String(error) });
    process.exit(1);
  },
);

process.on("message", async ({ id, ...line }: SpeakRequest) => {
  try {
    reply({ type: "spoken", id, ...(await (await voice).speak(line)) });
  } catch (error) {
    if (error instanceof TooLong) reply({ type: "tooLong", id });
    else reply({ type: "failed", id, message: error instanceof Error ? error.message : String(error) });
  }
});

async function load(): Promise<TtsAdapter> {
  const plan = JSON.parse(process.argv[2] ?? "") as Plan<TtsAdapterName>;
  const adapter = await ttsAdapter(plan);
  await adapter.load(plan.folder);
  // The first line is slower than the rest, so spend it on nothing. The system's voices never get faster.
  if (plan.adapter !== "os-voice") await adapter.speak({ text: "Ready.", voice: "af_heart", speed: 1 });
  return adapter;
}
