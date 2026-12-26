import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { clipsOn } from "./clip-list.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const page = read("../index.html");

it("shows the clips that media.json pins, all of them and no other", () => {
  const { files } = JSON.parse(read("../media.json")) as { files: { name: string }[] };
  assert.deepEqual(files.map(({ name }) => name).sort(), clipsOn(page));
  assert.equal(page.match(/<video\b/gi)?.length, clipsOn(page).length);
});

it("finds a clip however it is written, and refuses one that nobody would fetch", () => {
  const ways = ['<video src="media/a.mp4"></video>', "<video\n src='./media/a.mp4'></video>", "<video src=media/a.mp4 muted></video>", '<video muted><source type="video/mp4" src="media/a.mp4"></video>', '<link rel="preload" as="video" href="media/a.mp4">', "<div style=\"background: url(media/a.mp4)\">"];
  for (const way of ways) assert.deepEqual(clipsOn(way), ["a.mp4"], way);
  assert.deepEqual(clipsOn('<video src="media/b.mp4"></video><video src="media/a.mp4"></video><video src="./media/b.mp4"></video>'), ["a.mp4", "b.mp4"]);
  for (const odd of ["clips/a.mp4", "/media/a.mp4", "media/a.webm", "https://example.com/media/a.mp4", "media/a.mp4?new", "media/../a.mp4", "media/A.MP4", "https://example.com/get?file=media/a.mp4", "media/a.ogv", "media/a.m3u8"]) assert.throws(() => clipsOn(`<video><source src="${odd}"></video>`), /A clip has to be/, odd);
});

it("shows an entry for a provider with all that an entry needs", () => {
  const entry = JSON.parse(/<code id="entry">([^<]+)</.exec(page)?.[1] ?? "") as Record<string, unknown>;
  const { providers } = JSON.parse(read("../../../providers/registry.json")) as { providers: Record<string, unknown>[] };
  const needed = Object.keys(providers[0] ?? {}).filter((key) => providers.every((one) => key in one));
  assert.ok(needed.length > 5);
  assert.deepEqual(needed.filter((key) => !(key in entry)), []);
});
