// Runs in its own process, and that is the point: eSpeak NG is under the GPL and ALM isn't. ALM never ships
// it and never links to it. It only sends lines of text here and reads lines of phonemes back.
//
//   node engines/voice/phonemizer-child.ts <the phonemizer's folder>
import { join } from "node:path";
import { createInterface } from "node:readline";
import { pathToFileURL } from "node:url";
import type { PhonemeReply, PhonemeRequest } from "./phonemes.ts";

type Module = { phonemize: (text: string, language: string) => Promise<string[]> };

// Ctrl-C reaches the whole group. This ends when whoever started it closes its input.
process.on("SIGINT", () => undefined);
// Only answers go to the output. Whatever eSpeak prints there would end up between them.
const answer = process.stdout.write.bind(process.stdout);
process.stdout.write = process.stderr.write.bind(process.stderr);
const { phonemize } = (await import(pathToFileURL(join(process.argv[2] ?? "", "phonemizer.mjs")).href)) as Module;
const reply = (message: PhonemeReply): void => void answer(`${JSON.stringify(message)}\n`);
for await (const line of createInterface({ input: process.stdin })) {
  const { id, text, language } = JSON.parse(line) as PhonemeRequest;
  try {
    reply({ id, phonemes: (await phonemize(text, language)).join(" ") });
  } catch (error) {
    reply({ id, error: error instanceof Error ? error.message : String(error) });
  }
}
process.exit(0);
