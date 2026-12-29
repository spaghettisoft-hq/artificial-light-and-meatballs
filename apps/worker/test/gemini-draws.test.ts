// Gemini draws through Antigravity. A model hands ALM's words to the image tool, so ALM checks what the tool was told.
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { copyFile, mkdir, mkdtemp, readdir, rm, symlink, utimes, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { tool } from "../../../engines/tool.ts";
import { drawFrame } from "../src/agents/draw.ts";
import { nearest } from "../src/agents/draw-gemini.ts";
import { shares } from "../src/agents/sheets.ts";
import { AgentError } from "../src/agents/types.ts";
import { Later } from "../src/job.ts";
import { fakeAgents, type Scene } from "./fake-agents.ts";
import "./quiet.ts";

const notOnWindows = process.platform === "win32" && "Windows can't run the scripts that stand in for the tools.";
const folder = await mkdtemp(join(tmpdir(), "alm-gemini-"));
after(() => rm(folder, { recursive: true, force: true }));
const agents = await fakeAgents(folder);
const signal = new AbortController().signal;
const PNG = "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==";
const ROOM: Scene["geminiLeft"] = [{ window: "weekly", fraction: 0.9, resets: "2026-12-26T21:51:34Z" }, { window: "5h", fraction: 1 }];

const draw = (images: readonly string[] = [], prompt = "A kitchen.", aspect = "16:9") => drawFrame({ by: "google", prompt, images, aspect }, { folder, signal, until: 80 });
const asked = async () => (await agents.requests()).map(({ prompt }) => prompt);
const kept = async (): Promise<string[]> => (await readdir(join(folder, "bin", "brain"), { recursive: true }).catch(() => [])).filter((name) => name.endsWith(".png"));

/** A small picture of one color. */
async function picture(name: string, color: string): Promise<string> {
  const path = join(folder, `${name}.png`);
  execFileSync(tool("ffmpeg"), ["-loglevel", "error", "-y", "-f", "lavfi", "-i", `color=${color}:s=160x90`, "-frames:v", "1", path]);
  return path;
}

describe("Gemini draws", { skip: notOnWindows }, () => {
  it("with exactly the words and pictures ALM gave it, and no other tool", async () => {
    await agents.play([{ draw: PNG }, { geminiLeft: ROOM }]);
    const [one, two] = [await picture("one", "red"), await picture("two", "blue")];
    const words = "A kitchen.\n\nThey say “no”.\nThe picture is 2:3, upright.";
    const made = await draw([one, two], words, "2:3, upright");
    assert.deepEqual([made.mime, made.rights, readFileSync(made.path, "base64")], ["image/png", "cleared", PNG]);
    const [request] = await agents.requests();
    assert.deepEqual(request?.files, [one, two].map((path) => readFileSync(path, "base64")));
    assert.match(request?.prompt ?? "", /\nASPECT 2:3\nWORDS\n/);
    assert.equal(request?.prompt.split("\nWORDS\n")[1], words);
    assert.match(request?.role ?? "", /\ntools: \[generate_image\]\n/);
    assert.deepEqual(JSON.parse(request?.args[request.args.indexOf("--settings") + 1] ?? ""), { useG1Credits: false, permissions: { allow: [] } });
    assert.deepEqual(await kept(), [], "Its own copy is gone.");
  });

  it("puts more than three pictures on sheets, and loses none", async () => {
    await agents.play([{ draw: PNG }, { geminiLeft: ROOM }]);
    const colors = ["red", "lime", "blue", "yellow", "magenta"];
    await draw(await Promise.all(colors.map((color) => picture(color, color))));
    const [request] = await agents.requests();
    assert.equal(request?.files?.length, 3);
    assert.match(request?.prompt ?? "", /5 pictures come with this, in 3 files\. File 1 is a sheet with pictures 1 and 2, each below its number\. File 2 is a sheet with pictures 3 and 4, each below its number\. File 3 is picture 5\./);
    assert.ok(request?.prompt.endsWith("\n\nA kitchen."));
    // Left and right on each sheet, in the middle of what is there.
    const at = async (file: number, x: number): Promise<string> => {
      const path = join(folder, `sheet-${file}.png`);
      await writeFile(path, Buffer.from(request?.files?.[file] ?? "", "base64"));
      return execFileSync(tool("ffmpeg"), ["-loglevel", "error", "-i", path, "-vf", `crop=2:2:${x}:200,scale=1:1`, "-frames:v", "1", "-pix_fmt", "rgb24", "-f", "rawvideo", "-"]).map((channel) => (channel > 128 ? 1 : 0)).join("");
    };
    assert.deepEqual([await at(0, 300), await at(0, 1_324), await at(1, 300), await at(1, 1_324)], ["100", "010", "001", "110"]);
  });

  it("keeps no picture that was made from other words, in another shape or without somebody's face, and asks once more", async () => {
    const face = await picture("face", "red");
    for (const wrong of [{ tells: "A nicer kitchen." }, { takes: 0 }, { shape: "9:16" }]) {
      await agents.play([{ draw: PNG, ...wrong, once: true }, { draw: PNG }, { geminiLeft: ROOM }]);
      assert.equal(readFileSync((await draw([face])).path, "base64"), PNG);
      assert.equal((await asked()).length, 2);
      await agents.play([{ draw: PNG, ...wrong }, { geminiLeft: ROOM }]);
      await assert.rejects(draw([face]), /didn’t draw what it was asked for/);
      assert.deepEqual([(await asked()).length, await kept()], [2, []]);
    }
  });

  it("goes on when Antigravity no longer writes down what it did", async () => {
    await agents.play([{ draw: PNG, forgets: true }, { geminiLeft: ROOM }]);
    assert.equal((await draw()).mime, "image/png");
  });

  it("takes nothing but a picture from this very run", async () => {
    const other = await picture("holiday", "red");
    for (const say of [other, "/etc/hosts", "I'd rather not."]) {
      await agents.play([{ say }, { geminiLeft: ROOM }]);
      await assert.rejects(draw(), (error) => error instanceof AgentError && /Nothing was drawn/.test(error.message));
    }
    assert.ok(readFileSync(other).length > 0, "And it deletes nobody's file.");
    // A link in the right place that leads elsewhere, and a folder that ends like a picture.
    const id = "11111111-2222-4333-8444-555555555555";
    const run = join(folder, "brain", id);
    await mkdir(join(run, "folder.png"), { recursive: true });
    await symlink(other, join(run, "link.png"));
    for (const say of [join(run, "link.png"), join(run, "folder.png")]) {
      await agents.play([{ say, conversation: id }, { geminiLeft: ROOM }]);
      await assert.rejects(draw(), /Nothing was drawn/);
    }
    assert.deepEqual((await readdir(run)).toSorted(), ["folder.png", "link.png"]);
  });

  it("takes its picture by whatever path it is named", async () => {
    const id = "11111111-2222-4333-8444-666666666666";
    const [run, home] = [join(folder, "brain", id), join(folder, "home")];
    await mkdir(run, { recursive: true });
    await symlink(folder, home);
    for (const say of [`${run}/./made.png`, `${run}/../${id}/made.png`, join(home, "brain", id, "made.png"), `\`${join(run, "made.png")}\``]) {
      const made = join(run, "made.png");
      await copyFile(await picture("made", "red"), made);
      // Its clock can be behind.
      await utimes(made, 1_000, 1_000);
      await agents.play([{ say, conversation: id }, { geminiLeft: ROOM }]);
      assert.equal((await draw()).mime, "image/png", say);
      assert.equal((await agents.requests()).length, 1);
      assert.deepEqual(await readdir(run), []);
    }
  });

  it("waits when there is little left, or when nobody can say how much, and asks for nothing then", async () => {
    for (const [left, why] of [
      [[{ window: "weekly", fraction: 0.2, resets: "2026-12-26T21:51:34Z" }], /^Drawing waits until \w+day/],
      [[{ window: "weekly", fraction: 0.9 }, { window: "5h", fraction: 0.1 }], /^Drawing waits/],
      [[{ window: "weekly" }], /^Drawing waits/],
      // Room for the next hours says nothing about the week.
      [[{ window: "5h", fraction: 0.9 }], /can't see how much/],
      [undefined, /can't see how much of the Gemini subscription/],
    ] as const) {
      await agents.play([{ draw: PNG }, ...(left ? [{ geminiLeft: [...left] }] : [])]);
      await assert.rejects(draw(), (error) => error instanceof Later && why.test(error.message));
      assert.deepEqual(await asked(), []);
    }
    // The tool can count its pictures by itself, and then its own word counts.
    await agents.play([{ say: "Error: quota reached for image generation." }, { geminiLeft: ROOM }]);
    await assert.rejects(draw(), (error) => error instanceof Later);
  });
});

describe("what fits", () => {
  it("shares pictures out in their order, with the last ones largest", () => {
    assert.deepEqual([0, 1, 3, 4, 5, 8].map((count) => shares(count, 3)), [[], [[1]], [[1], [2], [3]], [[1, 2], [3], [4]], [[1, 2], [3, 4], [5]], [[1, 2, 3], [4, 5, 6], [7, 8]]]);
  });

  it("finds the closest shape the tool knows", () => {
    assert.deepEqual(["16:9", "9:16", "1:1", "4:5", "2:3, upright", "16:9, lying", "21:9", "odd"].map(nearest), ["16:9", "9:16", "1:1", "3:4", "2:3", "16:9", "16:9", "16:9"]);
  });
});
