// The panel against the real API, with the real renderer and pretend agents.
import assert from "node:assert/strict";
import { it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { QUIET_MIX } from "../../../engines/test/bench.ts";
import { newId, type Section } from "../../web/src/protocol/index.ts";
import { until } from "./fake-api.ts";
import { fakeAgents } from "./fake-agents.ts";
import { openStudio } from "./studio.ts";

const { at, library, projectId, create, patch, run } = await openStudio();
const agents = await fakeAgents(at("agents"));

const sceneId = newId();
await create("scene", { order: "a0", title: "Kitchen", status: "open", action: "", sound: "" }, sceneId);
const line = await create("beat", { sceneId, order: "a0", speaker: "Karen", line: "Is that my pot?", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] });
const card = (frames: number): Section => ({ id: newId(), type: "card", template: "title", text: { title: "The Long Boil" }, frames, sceneId });
const newCut = (number: number, frames: number) =>
  create("cut", { name: `Cut ${number}`, number, status: "draft", basis: {}, mix: { ...QUIET_MIX, targetLufs: -20 }, format: { width: 640, height: 360, fps: 24 }, sections: [card(frames)] });
const filmOf = async (cutId: string) => {
  const cut = await library.find("cut", cutId, projectId);
  return cut && library.find("asset", cut.data.renderAssetId ?? "", null);
};

it("screens a cut that was never rendered, so he asks only once", async () => {
  const cut = await newCut(1, 48);
  await agents.play([{ say: { findings: [{ from: "0:00:00", to: "0:01:00", severity: "low", what: "It drags.", evidence: "Nothing moves." }] } }]);
  const job = await run("panel", { cutId: cut.id, seats: ["pace"] });
  assert.equal(job.status, "succeeded", job.error);
  assert.equal((job.result?.noteIds as string[]).length, 1);
  assert.equal((await filmOf(cut.id))?.data.frames, 48);
});

it("reads the subtitles of the film it made, also after the script has moved on", async () => {
  const cut = await newCut(2, 72);
  const seen = { story: "A pot.", findings: [] };
  await agents.play([{ say: seen }]);
  await run("panel", { cutId: cut.id, seats: ["coldViewer"] });
  await patch(line, { line: "Whose pot is that?" });
  await agents.play([{ say: seen }]);
  const again = await run("panel", { cutId: cut.id, seats: ["coldViewer"] });
  assert.deepEqual(again.result?.problems, []);
  const [asked] = await agents.requests();
  assert.match(asked?.prompt ?? "", /Is that my pot\?/);
  assert.doesNotMatch(asked?.prompt ?? "", /Whose pot/);
});

/** Shows a cut to the panel and changes it the moment its first film is on it, before that is ready. */
async function screenWhileHeEdits(cutId: string, fields: Parameters<typeof patch<"cut">>[1]) {
  await agents.play([{ say: { findings: [] } }]);
  const screening = run("panel", { cutId, seats: ["pace"] });
  const rendered = await until(async () => {
    await sleep(10);
    const now = await library.find("cut", cutId, projectId);
    return now?.data.renderAssetId !== undefined && now;
  }, "the first film");
  await patch(rendered, fields);
  return screening;
}

it("renders again when he changes the cut before its film is ready", async () => {
  const cut = await newCut(3, 480);
  const job = await screenWhileHeEdits(cut.id, { sections: [card(96)] });
  assert.equal(job.status, "succeeded", job.error);
  assert.equal((await filmOf(cut.id))?.data.frames, 96);
});

it("puts the same film back on when only the captions changed", async () => {
  const cut = await newCut(4, 432);
  const job = await screenWhileHeEdits(cut.id, { captions: [{ id: newId(), at: 0, frames: 48, text: "Is that MY pot?" }] });
  assert.equal(job.status, "succeeded", job.error);
  assert.equal((await filmOf(cut.id))?.data.frames, 432);
});

it("reads the newest subtitles when the same film got new captions", async () => {
  const cut = await newCut(5, 120);
  const seen = { story: "A pot.", findings: [] };
  const screen = async (): Promise<string> => {
    await agents.play([{ say: seen }]);
    await run("panel", { cutId: cut.id, seats: ["coldViewer"] });
    return (await agents.requests())[0]?.prompt ?? "";
  };
  await screen();
  const film = await library.find("cut", cut.id, projectId);
  assert(film);
  await patch(film, { captions: [{ id: newId(), at: 0, frames: 48, text: "Is that MY pot?" }] });
  assert.match(await screen(), /Is that MY pot\?/);
  // This one makes no film of its own, so it has to find the right words among the earlier ones.
  assert.match(await screen(), /Is that MY pot\?/);
});
