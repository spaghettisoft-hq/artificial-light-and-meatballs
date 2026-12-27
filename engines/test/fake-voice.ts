// Answers like `voice/child.ts` without a model. "hang" in a line, or FAKE_VOICE while loading, never answers. "crash" in
// one ends it. A plan can name a file in `said`, for every line it gets, and the most letters it holds in `limit`. With FAKE_VOICE_PIDS it starts a program that won't stop when asked, and writes both numbers to that file.
import { spawn } from "node:child_process";
import { appendFileSync, writeFileSync } from "node:fs";
import { endOwnGroup } from "../process.ts";
import type { SpeakReply, SpeakRequest } from "../voice/speaker.ts";

const reply = (message: SpeakReply): void => void process.send?.(message);
process.on("disconnect", endOwnGroup);
if (process.env.FAKE_VOICE_PIDS) {
  const helper = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: "ignore" });
  writeFileSync(process.env.FAKE_VOICE_PIDS, `${process.pid} ${helper.pid}`);
}
if (process.env.FAKE_VOICE !== "hangs-loading") reply({ type: "ready" });
const { said, limit } = JSON.parse(process.argv[2] ?? "{}") as { said?: string; limit?: string };
process.on("message", ({ id, ...line }: SpeakRequest) => {
  const { text } = line;
  if (said) appendFileSync(said, `${JSON.stringify(line)}\n`);
  if (limit && text.length > Number(limit)) return reply({ type: "tooLong", id });
  if (text.includes("crash")) process.exit(3);
  if (!text.includes("hang")) reply({ type: "spoken", id, samples: new Float32Array(2_400).fill(0.2), rate: 24_000 });
});
