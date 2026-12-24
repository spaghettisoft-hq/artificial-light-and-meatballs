#!/usr/bin/env node
// Prints the scratch voices a character can have. The id goes in `character.voice.voiceId`.
//
//   node scripts/voices.ts [--json]
import { DEFAULT_VOICE, SCRATCH_VOICES } from "../engines/voice/voices.ts";

if (process.argv.includes("--json")) {
  console.log(JSON.stringify(SCRATCH_VOICES, null, 2));
} else {
  for (const { id, name, gender, accent, description } of SCRATCH_VOICES) {
    const mark = id === DEFAULT_VOICE ? " (default)" : "";
    console.log(`${id.padEnd(12)} ${name.padEnd(9)} ${`${accent} ${gender}`.padEnd(16)} ${description}${mark}`);
  }
}
