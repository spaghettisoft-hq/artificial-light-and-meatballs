// Answers like `voice/child.ts` without a model. "hang" in a line, or FAKE_VOICE while loading, never answers.
import type { SpeakReply, SpeakRequest } from "../voice/speaker.ts";

const reply = (message: SpeakReply): void => void process.send?.(message);
process.on("disconnect", () => process.exit(0));
if (process.env.FAKE_VOICE !== "hangs-loading") reply({ type: "ready" });
process.on("message", ({ id, text }: SpeakRequest) => {
  if (!text.includes("hang")) reply({ type: "spoken", id, samples: new Float32Array(2_400).fill(0.2), rate: 24_000 });
});
