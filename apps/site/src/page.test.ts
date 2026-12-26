import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { clipsOn } from "./clip-list.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const page = read("../index.html");

it("shows the clips that media.json pins, all of them and no other", () => {
  const { files } = JSON.parse(read("../media.json")) as { files: { name: string }[] };
  assert.deepEqual(files.map(({ name }) => name).sort(), clipsOn(page));
  assert.equal(page.match(/<video\b/g)?.length, clipsOn(page).length);
});

it("finds a clip however it is written, and refuses one that nobody would fetch", () => {
  assert.deepEqual(clipsOn(`<video id="a" src="./media/b.mp4"></video><video src='media/a.mp4'><source type="video/mp4" src=media/c.mp4></video><video\n  muted\n  src="media/a.mp4"></video>`), ["a.mp4", "b.mp4", "c.mp4"]);
  for (const odd of ['src="clips/a.mp4"', 'src="/media/a.mp4"', 'src="media/a.webm"', 'src="https://example.com/media/a.mp4"', "muted", 'data-src="media/a.mp4"']) assert.throws(() => clipsOn(`<video ${odd}></video>`), /A clip has to be/, odd);
});

it("shows an entry for a provider with all that an entry needs", () => {
  const entry = JSON.parse(/<code id="entry">([^<]+)</.exec(page)?.[1] ?? "") as Record<string, unknown>;
  const { providers } = JSON.parse(read("../../../providers/registry.json")) as { providers: Record<string, unknown>[] };
  const needed = Object.keys(providers[0] ?? {}).filter((key) => providers.every((one) => key in one));
  assert.ok(needed.length > 5);
  assert.deepEqual(needed.filter((key) => !(key in entry)), []);
});
