// Runs in its own process. The model stays loaded here, and a crash in it can't take the worker down.
import { endOwnGroup } from "../process.ts";
import type { SttAdapterName } from "../tools/catalog.ts";
import { type Plan, type SttAdapter, sttAdapter } from "./adapter.ts";
import type { HearReply, HearRequest } from "./listener.ts";

const reply = (message: HearReply): void => void process.send?.(message);
// The model aborts when a process exits around it, and macOS files that as a crash. This doesn't, and it takes along what an adapter started.
process.on("disconnect", endOwnGroup);
// Ctrl-C reaches the whole group. The parent decides when this ends.
process.on("SIGINT", () => undefined);

const ear = load();
ear.then(
  () => reply({ type: "ready" }),
  (error: unknown) => {
    reply({ type: "broken", message: error instanceof Error ? error.message : String(error) });
    process.exit(1);
  },
);

process.on("message", async ({ id, sound }: HearRequest) => {
  try {
    reply({ type: "heard", id, text: await (await ear).hear(sound) });
  } catch (error) {
    reply({ type: "failed", id, message: error instanceof Error ? error.message : String(error) });
  }
});

async function load(): Promise<SttAdapter> {
  const plan = JSON.parse(process.argv[2] ?? "") as Plan<SttAdapterName>;
  const adapter = await sttAdapter(plan);
  await adapter.load(plan.folder);
  // The first phrase is slower than the rest, so spend it on a second of nothing.
  await adapter.hear(new Uint8Array(32_000));
  return adapter;
}
