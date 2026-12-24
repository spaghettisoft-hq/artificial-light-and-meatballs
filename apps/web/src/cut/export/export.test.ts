import { describe, expect, it } from "vitest";
import { type Choices, FOR_GUESTS, presetsFor, sentenceFor } from "./choices";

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
