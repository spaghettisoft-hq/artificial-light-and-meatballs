// What a critic is shown and what is written down, from a list of entities and clips that FFmpeg makes up. The whole way from a yes is in produce.test.ts.
import assert from "node:assert/strict";
import { mkdtemp, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, before, beforeEach, it } from "node:test";
import { ffmpeg } from "../../../engines/tool.ts";
import { type DataOf, type Entity, previsMark, type PrevisSpec } from "../../web/src/protocol/index.ts";
import { Away } from "../src/http.ts";
import type { JobContext } from "../src/job.ts";
import { judge, sampleTakeFrames } from "../src/shoot/judge.ts";
import { Snapshot } from "../src/snapshot.ts";
import { fakeAgents } from "./fake-agents.ts";
import "./quiet.ts";

type Critic = DataOf<"take">["critic"];
const folder = await mkdtemp(join(tmpdir(), "alm-judge-"));
after(() => rm(folder, { recursive: true, force: true }));
const agents = await fakeAgents(join(folder, "agents"));
const SPEC: PrevisSpec = { version: 1, shot: { width: 640, height: 360, fps: 24, frames: 48, framing: { move: "dollyTrack" } }, assets: [] };
const YES = { approvalId: "yes", quoteId: "quote" };

before(async () => {
  const wide = "trim=end_frame=1,loop=loop=-1:size=1,setpts=N/24/TB";
  const clip = (name: string, crop: string) => ffmpeg(["-f", "lavfi", "-i", "mandelbrot=s=1600x900:r=24:start_scale=0.8:end_scale=0.8", "-vf", `${wide},crop=640:360:${crop}`, "-t", "2", "-pix_fmt", "yuv420p", join(folder, name)]);
  await Promise.all([clip("moves.mp4", "x='n*12':y=200"), clip("stands.mp4", "x=300:y=200")]);
  await ffmpeg(["-f", "lavfi", "-i", "testsrc=s=640x360", "-frames:v", "1", join(folder, "still.png")]);
});

const entity = (kind: string, id: string, data: object): Entity => ({ id, kind, projectId: kind === "project" ? null : "film", rev: 1, updatedAt: "2026-12-01T00:00:00Z", updatedBy: { type: "owner", name: "" }, deleted: false, data }) as unknown as Entity;
const asset = (id: string, file: string, more: object = {}): Entity => {
  const isClip = file.endsWith(".mp4");
  return entity("asset", id, { sha256: `${id}:${file}`, name: id, mime: isClip ? "video/mp4" : "image/png", bytes: 1, media: isClip ? "video" : "image", rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: { proxy: `${id}:${file}` }, ...(isClip && { frames: 48, fps: 24 }), ...more });
};

type Options = { takes?: { file: string; refs?: Record<string, string>; frames?: number }[]; more?: Entity[]; previs?: string; download?: (sha: string) => Promise<string> | undefined };
let written: Map<string, Critic>;
let shown: () => Promise<number>;
beforeEach(() => {
  written = new Map();
  shown = async () => (await agents.requests()).at(-1)?.pictures ?? 0;
});

/** Has the takes of one shot judged. Each file on the list is what its asset's hash ends with. */
async function judged({ takes = [{ file: "moves.mp4" }], more = [], previs, download = () => undefined }: Options): Promise<void> {
  const all = [
    entity("project", "film", { type: "commercial", title: "", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false }),
    entity("scene", "scene", { order: "a0", title: "", status: "open", action: "A pot", sound: "", ...(previs && { previs: { mode: "previs-3d", spec: SPEC, assetId: previs, mark: previsMark(SPEC) } }) }),
    entity("beat", "beat", { sceneId: "scene", order: "a0", line: "", action: "It boils", advance: { type: "frames", frames: 48 }, gapFrames: 0, alternates: [] }),
    entity("shot", "shot", { sceneId: "scene", order: "a0", beatIds: ["beat"], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 48 }),
    ...takes.flatMap(({ file, refs = {}, frames }, index) => {
      const number = index + 1;
      const recipe = { provider: "higgsfield", model: "kling4_0", prompt: "", params: { roles: refs }, referenceAssetIds: Object.keys(refs) };
      return [
        asset(`clip${number}`, file, frames === undefined ? {} : { frames }),
        entity("take", `take${number}`, { shotId: "shot", number, assetId: `clip${number}`, recipe, status: "ready" }),
        entity("job", `job${number}`, { type: "generate", status: "succeeded", attempt: 1, input: { quoteId: "quote", shotId: "shot", recipe }, paid: { approvalId: "yes", state: "succeeded" } }),
      ];
    }),
    ...more,
  ];
  const ctx = {
    folder: await mkdtemp(join(folder, "job-")), signal: new AbortController().signal, projectId: "film", jobId: "job", progress: () => undefined,
    listener: { status: async () => ({ state: "off" }) },
    files: { download: async (sha: string) => (await download(sha)) ?? join(folder, sha.split(":")[1] ?? "") },
    writes: { edit: async (_step: string, { id }: { id: string }, _label: string, decide: () => { critic: Critic }) => void written.set(id, decide().critic) },
  } as unknown as JobContext;
  await judge(ctx, new Snapshot("film", all), YES);
}
const say = (takes: object[], best = 1) => agents.play([{ say: { takes: takes.map((one, index) => ({ take: index + 1, isRight: true, what: "Fine.", until: "", ...one })), best, why: "It boils in time." } }]);

it("judges the others when one take can't be opened, and lets nobody but a studio that is gone stop it", async () => {
  const takes = [{ file: "moves.mp4" }, { file: "moves.mp4" }];
  await agents.play([{ say: { takes: [{ take: 2, isRight: true, what: "Fine.", until: "" }], best: 2, why: "It boils in time." } }]);
  await judged({ takes, download: (sha) => (sha.startsWith("clip1") ? Promise.reject(new Error("The file is gone.")) : undefined) });
  assert.deepEqual([...written], [["take2", { why: "It boils in time." }]]);
  assert.equal(await shown(), 1);

  written.clear();
  await judged({ takes, download: () => Promise.reject(new Error("The file is gone.")) });
  assert.equal(written.size, 0);
  await assert.rejects(judged({ takes, download: () => Promise.reject(new Away("ALM can't be reached.")) }), Away);
});

it("keeps what a critic says about a place in the take to where the take is", async () => {
  const flicker = { fix: "postfx", fixNote: "The lamp flickers." };
  const cases: [object, Critic][] = [
    [{ ...flicker, from: "0:01:00", to: "0:01:11" }, { why: "It boils in time.", fix: "postfx", fixNote: "The lamp flickers.", frames: [24, 36] }],
    // It ends with the take, however far the model thinks it goes.
    [{ ...flicker, from: "0:01:00", to: "0:09:00", until: "999999999:59:23" }, { why: "It boils in time.", untilMs: 2000, fix: "postfx", fixNote: "The lamp flickers.", frames: [24, 48] }],
    [{ ...flicker, from: "0:07:00", to: "0:09:00" }, { why: "It boils in time.", fix: "postfx", fixNote: "The lamp flickers." }],
    [{ ...flicker, from: "0:01:11", to: "0:01:00" }, { why: "It boils in time.", fix: "postfx", fixNote: "The lamp flickers." }],
  ];
  for (const [said, critic] of cases) {
    await say([said]);
    await judged({});
    assert.deepEqual(written.get("take1"), critic);
  }
});

it("holds only a take against the shot in 3D whose model got that clip", async () => {
  const staging = asset("staged", "moves.mp4", { origin: "render" });
  await say([{}]);
  await judged({ takes: [{ file: "stands.mp4", refs: { staged: "video_references" } }], more: [staging], previs: "staged" });
  assert.deepEqual(written.get("take1"), { why: "The camera moves in the 3D staging, and here it stands still.", isWrong: true, fix: "regenerate" });
  // This one only had a first frame, and nobody told it where the camera goes.
  await say([{}]);
  await judged({ takes: [{ file: "stands.mp4" }], more: [staging], previs: "staged" });
  assert.deepEqual(written.get("take1"), { why: "It boils in time." });
  // A clip that may never leave is measured here all the same.
  await say([{}]);
  const ours = asset("staged", "moves.mp4", { origin: "render", photoOfPerson: true });
  await judged({ takes: [{ file: "stands.mp4", refs: { staged: "video_references" } }], more: [ours], previs: "staged" });
  assert.equal(written.get("take1")?.isWrong, true);
  // And without it the take is looked at like any other.
  await say([{}]);
  await judged({ takes: [{ file: "stands.mp4", refs: { staged: "video_references" } }], more: [staging], previs: "staged", download: (sha) => (sha.startsWith("staged") ? Promise.reject(new Error("The file is gone.")) : undefined) });
  assert.deepEqual(written.get("take1"), { why: "It boils in time." });
});

it("shows nobody outside a drawing or a frame in 3D that was made from somebody's photo, however far back", async () => {
  const still = (id: string, more: object = {}) => [asset(id, "still.png", more), entity("take", `${id}-take`, { shotId: "shot", number: 9, assetId: id, status: "ready", recipe: { provider: "codex", model: "m", prompt: "", params: {}, referenceAssetIds: [] } })];
  const takes = [{ file: "moves.mp4", refs: { drawn: "start_image" } }];
  const photo = asset("photo", "still.png", { photoOfPerson: true });
  await say([{}]);
  await judged({ takes, more: still("drawn") });
  assert.equal(await shown(), 2, "the drawing and the take");
  await say([{}]);
  await judged({ takes, more: [photo, asset("between", "still.png", { madeFrom: ["photo"] }), ...still("drawn", { madeFrom: ["between"] })] });
  assert.equal(await shown(), 1, "only the take");
  assert.deepEqual(written.get("take1"), { why: "It boils in time." });
});

it("scales contact sheets past twelve frames on longer takes without exceeding three sheets", async () => {
  assert.equal(sampleTakeFrames(48, 24).length, 12);
  assert.equal(sampleTakeFrames(288, 24).length, 12);
  assert.equal(sampleTakeFrames(480, 24).length, 20);
  assert.equal(sampleTakeFrames(720, 24).length, 30);
  assert.equal(sampleTakeFrames(1080, 24).length, 36);
  assert.deepEqual([sampleTakeFrames(480, 24)[0], sampleTakeFrames(480, 24).at(-1)], [0, 479]);

  await ffmpeg(["-f", "lavfi", "-i", "testsrc=s=320x180:r=24", "-t", "20", "-pix_fmt", "yuv420p", join(folder, "long.mp4")]);
  await say([{}]);
  await judged({ takes: [{ file: "long.mp4", frames: 480 }] });
  assert.equal(await shown(), 2, "two contact sheets for a 20-second take");
  assert.deepEqual(written.get("take1"), { why: "It boils in time." });
});
