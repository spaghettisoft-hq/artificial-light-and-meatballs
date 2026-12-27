// Looks at the worker's bundle from the inside. `bundle.test.ts` builds it into one, next to the worker's own scripts.
import { mkdir } from "node:fs/promises";
import { join } from "node:path";
import { filmFromCut } from "../../web/src/film/index.ts";
import type { EntityOf } from "../../web/src/protocol/index.ts";
import { drawStill } from "../../../engines/cut/still.ts";
import { Stage } from "../../../engines/cut/stage.ts";
import { bringLabelFont } from "../../../engines/media/label.ts";
import { renderPrevis } from "../../../engines/previs/runner.ts";
import { findOnPath } from "../../../engines/process.ts";
import { ownCatalog } from "../../../engines/tools/catalog.ts";
import { Listener } from "../../../engines/voice/listener.ts";
import { Phonemizer } from "../../../engines/voice/phonemes.ts";
import { Speaker } from "../../../engines/voice/speaker.ts";
import { readRole } from "../src/agents/prompts.ts";
import { onePicture } from "./one-picture.ts";

export type Asked = { folder: string; models: string; cut: EntityOf<"cut"> };
export type Found = { catalog: string[]; font: string; role: string; phonemes: string; voice: string; packed: string; ear: string; page: string; effects: { path: string; isGpu: boolean } };

const { folder, models, cut } = JSON.parse(process.argv[2] ?? "") as Asked;
const why = (work: Promise<unknown>): Promise<string> => work.then(() => "", (error: Error) => error.message);
const line = { text: "Hello.", voice: "af_heart", speed: 1 };

const phonemizer = new Phonemizer(models);
const speaker = new Speaker(undefined, async () => ({ state: "ready", plan: { adapter: "kokoro", folder: models, voices: {}, phonemizer: models }, entry: { outputRights: "cleared" } }));
const python = findOnPath("python3") ?? "/no/python";
const packed = new Speaker(undefined, async () => ({ state: "ready", plan: { adapter: "mlx-audio", folder: models, voices: {}, pack: { version: 1, python } }, entry: { outputRights: "cleared" } }));
const listener = new Listener(undefined, async () => ({ state: "ready", plan: { adapter: "whisper", folder: models, voices: {} } }));
await using stage = new Stage();
await drawStill(filmFromCut(cut, [cut]), { width: 640, height: 360, file: "png" }, join(folder, "card.png"), {
  stage, signal: new AbortController().signal, fetch: () => Promise.reject(new Error("A card needs no file.")),
});
const filmed = join(folder, "previs");
await mkdir(filmed, { recursive: true });
await renderPrevis({ spec: { version: 1, shot: { width: 320, height: 180, fps: 24, frames: 2, framing: { size: "MS" } }, assets: [{ id: "a", name: "A", source: { type: "mannequin" }, position: [0, 0, 0] }] } }, { folder: filmed });
const drawn = join(folder, "effects");
await mkdir(drawn, { recursive: true });
const found: Found = {
  catalog: ownCatalog().map(({ id }) => id),
  font: await bringLabelFont(folder),
  role: await readRole("panel/member"),
  phonemes: await phonemizer.withMarks("one two", "x"),
  voice: await why(speaker.speak(line)),
  packed: await why(packed.speak(line)),
  ear: await why(listener.hear(new Uint8Array(32_000))),
  page: await stage.version(),
  effects: await onePicture(drawn),
};
await phonemizer.close();
console.log(JSON.stringify(found));
