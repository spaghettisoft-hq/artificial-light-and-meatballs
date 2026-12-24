import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { filmFromCut } from "../../apps/web/src/film/index.ts";
import type { Entity } from "../../apps/web/src/protocol/index.ts";
import { captionsFor, toSrt, toVtt } from "../cut/captions.ts";
import { asset, cutOf, entity } from "./bench.ts";

describe("captions", () => {
  const scene = entity("scene", "one", { order: "a0", title: "One", status: "open", action: "", sound: "" });
  const beat = (id: string, line: string, frames: number, speaker = "Karen"): Entity =>
    entity("beat", id, { sceneId: "one", order: id, speaker, line, action: "", advance: { type: "frames", frames }, gapFrames: 12, alternates: [] });
  const long = "I have been standing at this window for forty-five minutes, and nobody has looked up at me, not even once.";
  const entities = [scene, beat("a1", "Hello.", 10), beat("a2", long, 96), beat("a3", "It's 10 PM", 48, "On screen")];
  const cut = cutOf([
    { id: "x", type: "card", template: "title", text: {}, frames: 24 },
    { id: "y", type: "clip", assetId: "clip", in: 0, frames: 200, fit: "cover", muted: true, sceneId: "one" },
  ]);
  const all = [cut, ...entities, asset("clip", { media: "video", mime: "video/mp4", frames: 400, fps: 24 })];
  const captions = captionsFor(filmFromCut(cut, all), all);

  it("follow the script inside each scene, and leave titles out", () => {
    assert.equal(captions.map(({ text }) => text.replaceAll("\n", " ")).join(" "), `Hello. ${long}`);
    assert.equal(captions[0]?.at, 24 + 12);
    assert.equal(captions[1]?.at, 24 + 12 + 10 + 12);
  });

  it("stay up long enough, never overlap and never run wide", () => {
    assert.equal(captions[0]?.frames, 22, "Held into the pause, up to the next line.");
    captions.forEach(({ at, frames }, index) => {
      assert(at + frames <= (captions[index + 1]?.at ?? 224));
    });
  });

  it("wrap to two short lines in a file", () => {
    for (const block of toSrt(captions, 24).trim().split("\n\n")) {
      const lines = block.split("\n").slice(2);
      assert(lines.length <= 2 && lines.every((line) => line.length <= 42), block);
    }
  });

  it("keep their time in a cut with another frame rate", () => {
    const faster = { ...filmFromCut(cut, all), fps: 30 };
    const [first, second] = captionsFor(faster, all);
    // The scene starts at frame 24 of the cut. Its script counts 24 frames a second.
    assert.equal(first?.at, 24 + 15);
    assert.equal(second?.at, 24 + Math.round((34 * 30) / 24));
  });

  it("come out as SRT and VTT", () => {
    const two = [{ at: 36, frames: 22, text: "Fish & <chips>" }];
    assert.equal(toSrt(two, 24), "1\n00:00:01,500 --> 00:00:02,417\nFish & <chips>\n");
    assert.equal(toVtt(two, 24), "WEBVTT\n\n00:00:01.500 --> 00:00:02.417\nFish &amp; &lt;chips&gt;\n");
  });
});
