// Stands in for a model and its pack. It speaks ALM's protocol for programs and makes its files with nothing but Node, so a test needs no
// weights. What it was asked goes to FAKE_RUNNER_LOG, when that is a file. In a prompt or a line, "crash" ends it, "memory" ends it as the
// system would, "full" says the memory is gone, "hang" never answers, "garble" answers nonsense, and "outside" names a file somewhere else,
// "linked" names a link to one, "unsure" says that its seed was -1, and "leaky" fails with words that are for nobody.
// "linger" takes a second and a half, so that somebody can change their mind meanwhile.
//
//   node engines/test/fake-runner.mjs [--log <file>]
import { spawn } from "node:child_process";
import { appendFileSync, copyFileSync, symlinkSync, writeFileSync } from "node:fs";
import { createInterface } from "node:readline";

const RATE = 24_000;
const log = process.argv[process.argv.indexOf("--log") + 1];
const answer = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const note = (what) => process.argv.includes("--log") && appendFileSync(log, `${JSON.stringify(what)}\n`);

function wav(path, seconds, value) {
  const count = Math.round(seconds * RATE);
  const file = Buffer.alloc(44 + count * 2);
  file.write("RIFF", 0);
  file.writeUInt32LE(36 + count * 2, 4);
  file.write("WAVEfmt ", 8);
  file.writeUInt32LE(16, 16);
  file.writeUInt16LE(1, 20);
  file.writeUInt16LE(1, 22);
  file.writeUInt32LE(RATE, 24);
  file.writeUInt32LE(RATE * 2, 28);
  file.writeUInt16LE(2, 32);
  file.writeUInt16LE(16, 34);
  file.write("data", 36);
  file.writeUInt32LE(count * 2, 40);
  for (let at = 0; at < count; at++) file.writeInt16LE(Math.round(Math.max(-1, Math.min(1, value(at / RATE))) * 32_767), 44 + at * 2);
  writeFileSync(path, file);
}

const sine = (hertz, at) => Math.sin(2 * Math.PI * hertz * at);
/** A click on every beat, over a quiet note. */
const music = (bpm) => (at) => 0.7 * sine(1_200, at) * Math.exp(-60 * (at % (60 / bpm))) + 0.05 * sine(220, at);

let loaded;
note({ started: process.pid, env: Object.keys(process.env).filter((name) => /KEY|TOKEN|SECRET/.test(name)), offline: process.env.HF_HUB_OFFLINE, scratch: process.env.TMPDIR });
for await (const line of createInterface({ input: process.stdin })) {
  const { id, op, ...ask } = JSON.parse(line);
  note({ op, ...ask });
  if (op === "load") loaded = ask.model;
  if (op === "unload") loaded = undefined;
  if (op !== "run") {
    answer({ id, ok: true, result: op === "probe" ? { protocol: 1 } : {} });
    continue;
  }
  const { does, request, out } = ask;
  const words = `${request.prompt ?? ""} ${request.text ?? ""}`;
  if (words.includes("linger")) await new Promise((done) => setTimeout(done, 1_500));
  if (!loaded) answer({ id, ok: false, error: "Nothing is loaded." });
  else if (words.includes("crash")) {
    process.stderr.write(`Traceback: /srv/somebody/secret ${words}\n`);
    process.exit(3);
  }
  else if (words.includes("memory")) process.kill(process.pid, "SIGKILL");
  else if (words.includes("full")) answer({ id, ok: false, code: "outOfMemory", error: "CUDA out of memory" });
  else if (words.includes("garble")) process.stdout.write("{ not an answer\n");
  else if (words.includes("outside")) answer({ id, ok: true, result: { path: "/etc/hosts" } });
  else if (words.includes("linked")) {
    symlinkSync(process.argv[1], out);
    answer({ id, ok: true, result: { path: out } });
  } else if (words.includes("leaky")) answer({ id, ok: false, error: `ValueError: /srv/somebody/secret ${words}` });
  else if (words.includes("hang")) {
    const helper = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000)"], { stdio: "ignore" });
    note({ pids: [process.pid, helper.pid] });
  } else {
    console.log("a library that likes to talk");
    answer({ id, progress: 0.5, message: "Halfway" });
    const seconds = request.durationTarget ?? 1;
    if (does === "music") wav(out, seconds, music(request.bpm ?? 120));
    else if (does === "lipsync") copyFileSync(request.video, out);
    // One half of a line is whispered and the other one shouted, as a model that acts would.
    else wav(out, seconds, (at) => (at < seconds / 2 ? 0.05 : 0.5) * sine(does === "tts" ? 200 : 500, at));
    answer({ id, ok: true, result: { path: out, seed: words.includes("unsure") ? -1 : (request.seed ?? 11) } });
  }
}
