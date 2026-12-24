// Runs in its own process. The model stays loaded here, and a crash in it can't take the worker down.
import { join } from "node:path";
import { initParakeet } from "@fugood/whisper.node";
import type { HearReply, HearRequest } from "./listener.ts";
import { ensureModel, PARAKEET } from "./model.ts";

const reply = (message: HearReply): void => void process.send?.(message);
// The model aborts when a process exits around it, and macOS files that as a crash. This doesn't.
process.on("disconnect", () => process.kill(process.pid, "SIGKILL"));
// Ctrl-C reaches the whole group. The parent decides when this ends.
process.on("SIGINT", () => undefined);

const load = async () => {
  const folder = await ensureModel(PARAKEET);
  const model = await initParakeet({ filePath: join(folder, ...Object.keys(PARAKEET.files)), useGpu: true });
  // The first phrase is slower than the rest, so spend it on a second of nothing.
  await model.transcribeData(new ArrayBuffer(32_000)).promise;
  return model;
};

const parakeet = load();
parakeet.then(
  () => reply({ type: "ready" }),
  (error: unknown) => {
    reply({ type: "broken", message: error instanceof Error ? error.message : String(error) });
    process.exit(1);
  },
);

process.on("message", async ({ id, sound }: HearRequest) => {
  try {
    const { promise } = (await parakeet).transcribeData(Uint8Array.from(sound).buffer);
    const { result } = await promise;
    reply({ type: "heard", id, text: result.trim() });
  } catch (error) {
    reply({ type: "failed", id, message: error instanceof Error ? error.message : String(error) });
  }
});
