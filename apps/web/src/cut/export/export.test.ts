// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Cut } from "../edit/shots";
import { type Choices, filesThatFit, FOR_GUESTS, limitsFor, limitsForAll, nameOf, offered, planFor, presetsFor, sentenceFor } from "./choices";

const all: Choices = { files: ["master", "web", "tall", "square", "captions", "stems", "poster", "page"], audience: "public", burn: false };
const wide = { framed: ["16:9"], isApproved: false };

describe("what an export makes", () => {
  it("says it in one line", () => {
    expect(sentenceFor({ files: ["master", "web", "captions"], audience: "public", burn: false }, wide, "Cut 09")).toBe("The master, a web version and captions of Cut 09");
    expect(sentenceFor({ files: ["poster"], audience: "private", burn: false }, wide, "Cut 09")).toBe("A poster of Cut 09, for private review");
  });

  it("asks the worker for each file by its own name, with the frame he stopped on", () => {
    expect(presetsFor(all, wide, 480)).toEqual(["master", "review", "master-9x16", "master-1x1", "captions", "stems", "poster@480"]);
  });

  it("never makes a master for private review, because it would not carry the notice", () => {
    expect(presetsFor({ ...all, audience: "private" }, wide, 480)).toEqual(["review", "review-9x16", "review-1x1", "captions", "stems", "poster@480"]);
    expect(sentenceFor({ files: ["master"], audience: "private", burn: false }, wide, "Cut 09")).toBe("A web version of Cut 09, for private review");
  });

  it("offers no cropped copy of a shape that he framed himself", () => {
    expect(presetsFor(all, { ...wide, framed: ["16:9", "9:16"] }, 0)).toEqual(["master", "review", "master-1x1", "captions", "stems", "poster@0"]);
    // A choice that has nothing left to make still makes something.
    expect(presetsFor({ files: ["tall"], audience: "public", burn: false }, { ...wide, framed: ["9:16"] }, 0)).toEqual(["review"]);
  });

  it("makes a page for guests only from an approved cut whose files are cleared", () => {
    const approved = { ...wide, isApproved: true };
    expect(presetsFor({ ...all, files: ["poster", "page"] }, approved, 480)).toEqual(["poster@480", "page@480"]);
    expect(presetsFor(FOR_GUESTS, approved)).toEqual(["page"]);
    expect(sentenceFor({ ...all, files: ["page"] }, approved, "Cut 09")).toBe("A page for guests of Cut 09");
    // What he chose for another cut stays chosen, and this one makes a web version.
    for (const [choices, limits] of [[all, wide], [{ ...all, audience: "private" }, approved]] as const) expect(presetsFor({ ...choices, files: ["page"] }, limits, 0)).toEqual(["review"]);
  });

  it("puts captions on everything but the master when he asks", () => {
    expect(presetsFor({ files: ["master", "web", "tall"], audience: "public", burn: true }, wide, 0)).toEqual(["master", "review+captions", "master-9x16+captions"]);
  });
});

describe("where each file is watched", () => {
  const cut = (id: string, over: Partial<Cut["data"]> = {}): Cut => ({
    id, kind: "cut", projectId: "p", rev: 1, deleted: false, updatedAt: "", updatedBy: { type: "owner", name: "Director" },
    data: { name: id, number: 1, status: "draft", sections: [{ id: "a", type: "still", assetId: "a", frames: 48 }], mix: { tracks: [], scores: [], duckDb: -12, targetLufs: -14 }, format: { width: 1920, height: 1080, fps: 24 }, basis: {}, ...over },
  });
  const upright = { width: 1080, height: 1920, fps: 24 };
  const film = cut("film");
  const short = cut("short", { number: 2, parentId: "film", versionOf: "film", format: upright, clip: { fromFrame: 0, toFrame: 24 } });
  const tall = cut("tall", { number: 3, parentId: "film", versionOf: "film", format: upright, status: "approved" });

  it("names the platforms next to the shapes, and the master by its own", () => {
    const said = (each: Cut, cuts: readonly Cut[]) => offered("public", limitsFor(each, cuts)).slice(0, 4).map(({ label, detail }) => `${label}, ${detail}`);
    expect(said(film, [film])).toEqual(["Master, YouTube 16:9", "Web, Up to 1080", "Shorts / TikTok / Reels 9:16, Cropped", "Square 1:1, Cropped"]);
    expect(said(tall, [film, tall])).toEqual(["Master, Shorts / TikTok / Reels 9:16", "Web, Up to 1080", "Square 1:1, Cropped", "Captions, SRT and VTT"]);
  });

  it("still crops a 9:16 of the film when only a Short has that shape", () => {
    expect(presetsFor(all, limitsFor(film, [film, short]), 0)).toContain("master-9x16");
    expect(presetsFor(all, limitsFor(film, [film, short, tall]), 0)).not.toContain("master-9x16");
    // The Short is 9:16 itself, and nothing of it is cropped to that again.
    expect(presetsFor(all, limitsFor(short, [film, short]), 0)).toEqual(["master", "review", "master-1x1", "captions", "stems", "poster@0"]);
  });

  it("offers several cuts what any of them can be, and gives each only what it allows", () => {
    const cuts = [film, short, tall];
    const together = limitsForAll(cuts.map((each) => limitsFor(each, cuts)));
    expect(offered("public", together).map(({ kind }) => kind)).toEqual(["master", "web", "square", "captions", "stems", "poster", "page"]);
    const page: Choices = { files: ["master", "page"], audience: "public", burn: false };
    expect(cuts.map((each) => presetsFor(page, limitsFor(each, cuts)))).toEqual([["master"], ["master"], ["master", "page"]]);
  });

  it("leaves out a cut that can have none of it, and says so, rather than make something else", () => {
    const cuts = [film, short, tall];
    const plan = (files: Choices["files"], chosen: readonly Cut[] = cuts) => planFor({ files, audience: "public", burn: false }, chosen, cuts);
    const said = (files: Choices["files"], chosen?: readonly Cut[]) => sentenceFor({ files, audience: "public", burn: false }, plan(files, chosen).limits, nameOf(plan(files, chosen)));
    expect(plan(["page"])).toMatchObject({ files: ["page"], going: [{ id: "tall" }], skipped: [{ id: "film" }, { id: "short" }] });
    expect(said(["page"])).toBe("A page for guests of tall (2 drafts skipped)");
    expect(said(["page"], [film, tall])).toBe("A page for guests of tall (1 draft skipped)");
    // With something else beside it, everybody gets their part of that.
    expect(plan(["master", "page"])).toMatchObject({ files: ["master", "page"], going: cuts, skipped: [] });
    expect(said(["master", "page"])).toBe("The master and a page for guests of 3 cuts");
    expect(cuts.map((each) => filesThatFit(["master", "page"], "public", limitsFor(each, cuts)))).toEqual([["master"], ["master"], ["master", "page"]]);
    // Without an approved one there is no page to ask for, and the line says what there is instead.
    expect(said(["page"], [film, short])).toBe("A web version of 2 cuts");
    // A Short in 9:16 is a 9:16 as it is.
    expect(filesThatFit(["tall"], "public", limitsFor(short, [film, short]))).toEqual(["web"]);
  });
});
