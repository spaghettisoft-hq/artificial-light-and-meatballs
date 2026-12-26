import assert from "node:assert/strict";
import { it } from "node:test";
import { cutOf, entity } from "../../../engines/test/bench.ts";
import { filmFromCut } from "../../web/src/film/index.ts";
import { fileName, safeStem } from "../src/jobs/file-name.ts";

it("says what a film is", () => {
  const cut = cutOf([], { targetFrames: 720 });
  const film = filmFromCut(cut, [cut]);
  const project = (title: string) => entity("project", "p", { type: "commercial", title, stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false });
  assert.equal(fileName({ project: project("The Window: \"why?\""), cut, film }, ["captions"], "mp4", "9x16"), "The Window- -why--, 30 seconds, 9x16, captions.mp4");
  for (const name of ["Short 2, The kitchen", "Short 2, The kitchen, 1:1"]) {
    const short = cutOf([], { name, clip: { fromFrame: 48, toFrame: 288 } });
    assert.equal(fileName({ project: project("The Window"), cut: short, film }, [], "mp4", "1x1"), "The Window, Short 2, The kitchen, 1x1.mp4");
  }
  assert.equal(fileName({ project: project(" "), cut: undefined, film }, [], "zip"), "Untitled.zip");
  assert.equal(fileName({ project: project("Con"), cut: undefined, film }, [], "mp4"), "_Con.mp4");
  assert.equal(fileName({ project: project("To be continued..."), cut: undefined, film }, [], "mp4"), "To be continued.mp4");
});

it("gives a file a name that every system can keep", () => {
  for (const [name, kept] of [
    ["Cut 4.1 — final", "Cut 4.1 — final"],
    ["what? <a|b> \"c\" *", "what- -a-b- -c- -"],
    ["..\\..\\evil", "-..-evil"],
    ["C:/Windows\\x", "C--Windows-x"],
    ["a\tb\nc\u001fd\u0000e\u007f", "a-b-c-d-e-"],
    ["film. . ", "film"],
    [".hidden", "hidden"],
    [" . . ", "Untitled"],
    ["", "Untitled"],
  ] as const) assert.equal(safeStem(name), kept, JSON.stringify(name));
});

it("never names a file after a device of Windows", () => {
  const ports = ["COM", "LPT"].flatMap((kind) => [1, 2, 3, 4, 5, 6, 7, 8, 9].map((number) => `${kind}${number}`));
  for (const device of ["CON", "PRN", "AUX", "NUL", "COM¹", "LPT³", "CONIN$", "CONOUT$", ...ports]) {
    for (const name of [device, device.toLowerCase(), `${device}.mp4`, `${device}.tar.gz`, `${device} .txt`]) assert.equal(safeStem(name), `_${name}`);
    assert.equal(safeStem(`${device}. `), `_${device}`);
  }
  for (const fine of ["CONTRACT", "COM", "COM0", "COM10", "LPTX", "my CON", "film.CON", "NULL", "CON, 9x16"]) assert.equal(safeStem(fine), fine);
});
