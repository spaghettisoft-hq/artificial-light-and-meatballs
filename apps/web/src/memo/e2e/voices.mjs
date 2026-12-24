// Says each line in a scratch voice: node voices.mjs <folder> <line>... A line that begins with a voice's name and a colon is in that voice.
import { writeFile } from "node:fs/promises";
import { join } from "node:path";
import { toWav } from "../../../../../engines/voice/sound.ts";
import { Speaker } from "../../../../../engines/voice/speaker.ts";

const [folder = "", ...lines] = process.argv.slice(2);
const speaker = new Speaker();
for (const [index, line] of lines.entries()) {
  const [, voice = "am_michael", text] = /^(?:([ab][fm]_\w+): )?(.*)$/s.exec(line);
  await writeFile(join(folder, `${index}.wav`), toWav(await speaker.speak({ text, voice, speed: 1.1 })));
}
await speaker.close();
