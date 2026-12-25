// The rules of the agent's desk and what the panel is told, without a studio.
import assert from "node:assert/strict";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { it } from "node:test";
import type { DataOf, Entity, EntityOf, Kind } from "../../web/src/protocol/index.ts";
import { newId } from "../../web/src/protocol/index.ts";
import { Desk } from "../src/crew/desk.ts";
import { Http } from "../src/http.ts";
import type { JobContext } from "../src/job.ts";
import { crew } from "../src/jobs/crew.ts";
import { papersFor } from "../src/panel/seats.ts";
import { wordsIn } from "../src/panel/words.ts";
import { Snapshot } from "../src/snapshot.ts";
import { until } from "./fake-api.ts";
import type { FindSession } from "../src/session.ts";

const projectId = newId();

function entity<K extends Kind>(kind: K, data: DataOf<K>, id = newId()): EntityOf<K> {
  return { id, kind, projectId: kind === "project" ? null : projectId, rev: 1, data, deleted: false, updatedAt: "2026-01-01T00:00:00Z", updatedBy: { type: "owner", name: "Director" } };
}
const project = entity("project", { type: "commercial", title: "Lost", stage: "cut", workspace: "studio", fps: 24, aspect: "16:9", archived: false }, projectId);
const snapshot = (...entities: EntityOf<Kind>[]): Snapshot => new Snapshot(projectId, [project, ...entities] as Entity[]);

/** Answers `/mcp` as told, each tool in its own time. */
async function studio(answers: Record<string, { text: string; isError?: boolean; hold?: Promise<void> } | "hang up" | "say nothing">, secrets = { now: "first", written: "first" }) {
  const asked: string[] = [];
  const server = createServer(async (request, response) => {
    const chunks: Buffer[] = [];
    for await (const chunk of request) chunks.push(chunk as Buffer);
    if (request.headers.authorization !== `Bearer ${secrets.now}`) return void response.writeHead(401).end("{}");
    const { name } = JSON.parse(Buffer.concat(chunks).toString()).params;
    asked.push(name);
    const answer = answers[name];
    if (!answer || answer === "hang up") return void request.socket.destroy();
    if (answer === "say nothing") return void response.end();
    await answer.hold;
    response.end(JSON.stringify({ jsonrpc: "2.0", id: 1, result: { content: [{ type: "text", text: answer.text }], isError: answer.isError ?? false } }));
  });
  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const origin = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  const session: FindSession = async () => ({ origin, agent: secrets.written });
  const http = new Http(session, "test");
  const job = { http, signal: new AbortController().signal, confirm: async () => undefined };
  const desk = await Desk.open({ job, signature: "The crew", projectId, tools: new Set(["edit_script", "add_note", "read_project"]), knows: () => true });
  const use = (name: string) => fetch(desk.url, { method: "POST", body: JSON.stringify({ jsonrpc: "2.0", id: 1, method: "tools/call", params: { name, arguments: {} } }) });
  return {
    desk, use, asked,
    async [Symbol.asyncDispose]() {
      await desk[Symbol.asyncDispose]();
      server.closeAllConnections();
      server.close();
    },
  };
}

it("remembers a change that landed while another call was being refused", async () => {
  let refuse = (): void => undefined;
  const hold = new Promise<void>((resolve) => (refuse = resolve));
  await using one = await studio({ add_note: { text: "No.", isError: true, hold }, edit_script: { text: `Done. change=${newId()} (undo takes it back)` } });
  const refused = one.use("add_note");
  await until(() => one.asked.includes("add_note"), "the first call");
  await one.use("edit_script");
  refuse();
  await refused;
  assert.equal(one.desk.edits.length, 1);
  assert.equal(one.desk.mayHaveActed, true);
});

it("lets an agent start over after reading or a refusal, and never after an answer got lost", async () => {
  await using one = await studio({ read_project: { text: "A film." }, add_note: { text: "No.", isError: true }, edit_script: "hang up" });
  await one.use("read_project");
  await one.use("add_note");
  assert.equal(one.desk.mayHaveActed, false);
  await one.use("edit_script");
  assert.equal(one.desk.mayHaveActed, true);
});

it("passes a call on once the server has started again, and only once", async () => {
  const secrets = { now: "second", written: "first" };
  await using one = await studio({ edit_script: { text: `Done. change=${newId()} (undo takes it back)` } }, secrets);
  const edited = one.use("edit_script");
  setTimeout(() => (secrets.written = "second"), 400);
  assert.equal((await edited).status, 200);
  assert.deepEqual([one.asked, one.desk.edits.length], [["edit_script"], 1]);
});

it("counts a change whose answer can't be read", async () => {
  await using one = await studio({ edit_script: "say nothing" });
  await one.use("edit_script");
  assert.equal(one.desk.mayHaveActed, true);
});

it("doesn't do a crew request again when its worker went down", async () => {
  const jobId = newId();
  const job = entity("job", { type: "crew", input: { prompt: "Cut it", context: {} }, status: "running", attempt: 2 }, jobId);
  const http = { json: async () => ({ seq: 1, entities: [project, job] }) };
  const ctx = { http, jobId, projectId, signal: new AbortController().signal } as unknown as JobContext;
  await assert.rejects(crew.run(ctx, { prompt: "Cut it", context: {} }), /cut off partway/);
});

const file = (name: string, more: Partial<DataOf<"asset">> = {}): DataOf<"asset"> => ({
  sha256: name, name, mime: "video/mp4", bytes: 1, media: "video", rights: "cleared", origin: "upload", silentOnly: false, workspace: "studio", tags: [], derived: {}, ...more,
});
type Sections = DataOf<"cut">["sections"];
const clip = (assetId: string, frames: number, sceneId?: string): Sections[number] => ({ id: newId(), type: "clip", assetId, in: 0, frames, fit: "cover", muted: false, ...(sceneId && { sceneId }) });
const cutOf = (sections: Sections, more: Partial<DataOf<"cut">> = {}): EntityOf<"cut"> =>
  entity("cut", { name: "Main", number: 1, status: "ready", sections, mix: { tracks: [], scores: [], duckDb: 0, targetLufs: -14 }, format: { width: 1920, height: 1080, fps: 24 }, basis: {}, ...more });
const person = (name: string): EntityOf<"character"> =>
  entity("character", { name, description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "parodyPending" });
const scene = (order: string): EntityOf<"scene"> => entity("scene", { order, title: "Kitchen", status: "open", action: "", sound: "" });
const beat = (sceneId: string, order: string, line: string, characterId?: string): EntityOf<"beat"> =>
  entity("beat", { sceneId, order, line, action: "", advance: { type: "frames", frames: 24 }, gapFrames: 0, alternates: [], ...(characterId && { characterId }) });

it("shows the rights seat everything behind a cut, also inside a render it uses, and nobody else", () => {
  const [shot, song, wall, inner] = [entity("asset", file("shot.mp4")), entity("asset", file("song.wav", { media: "audio" })), entity("asset", file("wall.png", { media: "image", rights: "unknown" })), entity("asset", file("inner.mp4", { origin: "render" }))];
  const [seen, unseen] = [person("Sloane"), person("Percy")];
  const [kitchen, gone] = [scene("a0"), scene("a1")];
  const mix = { tracks: [], scores: [{ id: "s", name: "Big Song", assetId: song.id, rights: "temp" as const }], activeScoreId: "s", duckDb: 0, targetLufs: -14 };
  const first = cutOf([clip(shot.id, 24, kitchen.id), { id: newId(), type: "card", template: "title", text: {}, frames: 24, background: wall.id }], { renderAssetId: inner.id, mix });
  const cutdown = cutOf([clip(inner.id, 24)], { name: "Short", number: 2 });
  const now = snapshot(shot, song, wall, inner, seen, unseen, kitchen, gone, beat(kitchen.id, "a0", "Hi.", seen.id), beat(gone.id, "a0", "Bye.", unseen.id), first, cutdown);
  for (const cut of [first, cutdown]) {
    const papers = papersFor("rightsAndLikeness", { now, cut, captions: [] }) ?? "";
    assert.match(papers, /“wall\.png”, image, unknown/);
    assert.match(papers, /“Big Song”, marked temp. Its file is “song\.wav”, audio, cleared/);
    assert.match(papers, /Sloane: a parody/);
    assert.doesNotMatch(papers, /Percy/);
  }
  // A track he turned off is not in the film, and neither is what it was made from.
  const off = { id: "t", role: "effects" as const, name: "Off", clips: [{ assetId: inner.id, at: 0, in: 0, frames: 24, gainDb: 0, fadeIn: 0, fadeOut: 0 }], gainDb: 0, muted: true, solo: false };
  const plain = cutOf([clip(shot.id, 24)], { name: "Plain", number: 3, mix: { tracks: [off], scores: [], duckDb: 0, targetLufs: -14 } });
  assert.doesNotMatch(papersFor("rightsAndLikeness", { now, cut: plain, captions: [] }) ?? "", /Big Song|Sloane/);
});

it("never gives the panel a line that was trimmed out of the cut", async () => {
  const kitchen = scene("a0");
  const shot = entity("asset", file("shot.mp4"));
  const cut = cutOf([clip(shot.id, 24, kitchen.id)], { renderAssetId: newId() });
  const now = snapshot(kitchen, shot, beat(kitchen.id, "a0", "Where is it?"), beat(kitchen.id, "a1", "On the bus."), cut);
  const words = await wordsIn(now, cut, async () => "");
  assert.deepEqual(words?.map(({ start, text }) => [start, text]), [[0, "Where is it?"]]);
});
