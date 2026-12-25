// A turn with Splicey: the screen in words, his tools, and what only the director's page can do. Against the real API, with a pretend Claude and a pretend page.
import assert from "node:assert/strict";
import { readFile, writeFile } from "node:fs/promises";
import { beforeEach, it } from "node:test";
import { newId, rankBetween } from "../../web/src/protocol/index.ts";
import { type Ask, type AskAnswer, askAnswer, type ScreenMap, type SpliceyContext, type Thing } from "../../web/src/protocol/splicey.ts";
import { type Call, Http, Refused } from "../src/http.ts";
import type { JobContext } from "../src/job.ts";
import { stayingHere } from "../src/providers/local.ts";
import { forThePage, shownOf } from "../src/splicey/answer.ts";
import { Names } from "../src/splicey/names.ts";
import { Screen } from "../src/splicey/screen.ts";
import { Splicey } from "../src/splicey/splicey.ts";
import { fakeAgents } from "./fake-agents.ts";
import { signedFor, until } from "./fake-api.ts";
import { openStudio } from "./studio.ts";

const { api, at, files, library, projectId, create, patch } = await openStudio(undefined, "derive=0");
const agents = await fakeAgents(at("agents"));

const said: string[] = [];
const asked: Ask[] = [];
/** A job that the Mac left in the middle. */
let begunBefore: string | undefined;
/** What the director's page answers. An error is what the studio says when nobody is there. */
let page: (ask: Ask) => AskAnswer | Refused = () => ({ isDone: true, says: "Pressed." });

/** The API, with a page that this test plays. */
class Played extends Http {
  override signedBy(name: string, lease?: string): Http {
    return new Played(signedFor(api), name, lease);
  }
  override async send(path: string, call: Call = {}): Promise<Response> {
    if (!path.endsWith("/said")) return super.send(path, call);
    said.push((call.json as { reply: string }).reply);
    return new Response(null, { status: 204 });
  }
  override async read<T>(path: string, call: Call, take: (response: Response) => Promise<T>): Promise<T> {
    if (begunBefore && path.startsWith("/api/sync?scope=studio")) {
      const job = { id: begunBefore, kind: "job", projectId: null, rev: 3, seq: 1, deleted: false, updatedAt: new Date().toISOString(), updatedBy: { type: "agent", name: "test" }, data: { type: "crew", input: {}, status: "running", attempt: 2 } };
      return super.read(path, call, async (response) => {
        const body = (await response.json()) as { entities: object[] };
        return take(Response.json({ ...body, entities: [...body.entities, job] }));
      });
    }
    if (!path.endsWith("/ask")) return super.read(path, call, take);
    const { ask } = call.json as { ask: Ask };
    asked.push(ask);
    const answer = page(ask);
    if (answer instanceof Refused) throw answer;
    return take(Response.json({ answer: askAnswer.parse(answer) }));
  }
}
const http = new Played(signedFor(api), "test");
const splicey = new Splicey(at("splicey"));
const context = (signal = new AbortController().signal) => ({ http, files, library, jobId: newId(), lease: "", projectId: null, signal }) as unknown as JobContext;
const box: Thing["box"] = [0, 0, 10, 10];

const scene = await create("scene", { order: "a0", title: "Kitchen", status: "open", action: "Karen stirs.", sound: "" });
let order: string | null = null;
const line = (words: string) => create("beat", { sceneId: scene.id, order: (order = rankBetween(order, null)), speaker: "Karen", line: words, action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] });
const [first, second] = [await line("It has been boiling for quite some time now, if you ask me."), await line("Longer than that.")];

const button = (name: string, more: Partial<Thing> = {}): Thing => ({ name, is: "button", label: name, press: "Does it", box, ...more });
const lineThing = (name: string, { id, rev, data }: typeof first): Thing => ({ name, is: "line", id, rev, label: `Karen: ${data.line}`, box });
async function screen(...more: Thing[]): Promise<ScreenMap> {
  const [a, b] = await Promise.all([first, second].map(({ id }) => library.find("beat", id, projectId)));
  return { page: `/p/${projectId}/board`, title: "The kitchen, on the stage.", projectId, size: [100, 100], things: [...(a ? [lineThing("line-a", a)] : []), ...(b ? [lineThing("line-b", b)] : []), ...more] };
}
const say = async (prompt: string, map: ScreenMap, more: Partial<SpliceyContext> = {}) => splicey.say(context(), prompt, { ask: "splicey", step: "say", page: "p1", map, ...more });
const lastHeard = async () => (await agents.requests()).at(-1)?.heard ?? [];

beforeEach(() => {
  said.length = 0;
  asked.length = 0;
  page = () => ({ isDone: true, says: "Pressed." });
});

it("never lets a name of the page stand for another line than the short name does", () => {
  const names = new Names(() => "beat");
  assert.deepEqual([names.of(first.id, 1), names.of(second.id, 2)], ["line1", "line2"]);
  // The page numbers what it shows, and a line can be on it twice.
  const shown: ScreenMap = { page: "/", title: "", size: [100, 100], things: [lineThing("line2", first), lineThing("line2-strip", first), button("line3")] } as unknown as ScreenMap;
  const map = new Screen(shown, names);
  const words = map.describe([]);
  assert.match(words, /line2-here/);
  assert.equal(map.find("line2-here")?.name, "line2");
  assert.equal(map.find("line2"), undefined);
  assert.equal(map.find("[line3]")?.is, "button");
});

it("reads the screen in short names, changes a line by one, and says what came of it", async () => {
  const words = "Cut. It runs shorter now.\n@ line1, nobody\n> Undo it\n> Show me";
  await agents.play([{ tool: "claude", calls: [{ name: "change", args: { label: "Cut the second line", ops: [{ op: "delete", id: "line2" }, { op: "patch", id: "line1", patch: { line: "Still boiling." } }] } }], say: words }]);
  const map = await screen();
  const answer = await say("cut this", map, { marks: [{ mark: 1, shape: "circle", on: [{ name: "line-b" }] }] });
  const [request] = await agents.requests();
  assert.match(request?.prompt ?? "", /- Mark 1, a circle around \[line2\]/);
  assert.match(request?.prompt ?? "", /\[line1\] line · “Karen: It has been boiling/);
  assert.doesNotMatch(request?.prompt ?? "", /[0-9a-f]{8}-[0-9a-f]{4}/, "No id is in it.");
  assert.match(request?.role ?? "", /You are Splicey/);
  assert.match((await lastHeard())[0] ?? "", /^Done, and the director sees it\. scene1 runs \d/);
  assert.deepEqual({ ...answer, changeIds: answer.changeIds.length }, { reply: "Cut. It runs shorter now.", offers: [{ label: "Undo it" }, { label: "Show me" }], about: [{ name: "line-a" }], changeIds: 1 });
  assert(said.length > 0 && said.every((all) => answer.reply.startsWith(all)), "What is for the page alone is never shown, and the end comes with the answer.");
  const [entry] = await library.history(first.id);
  assert.deepEqual([entry?.author.name, entry?.changeId], ["Splicey", answer.changeIds[0]]);
  assert.equal(await library.find("beat", second.id, projectId), undefined);

  await agents.play([{ tool: "claude", calls: [{ name: "undo", args: {} }], say: "Back." }]);
  assert.equal((await say("no, put it back", await screen())).changeIds.length, 1);
  assert.equal((await library.find("beat", second.id, projectId))?.data.line, "Longer than that.");
});

it("leaves what the director wrote meanwhile, and hears that it has to read again", async () => {
  const map = await screen();
  const now = await library.find("beat", first.id, projectId);
  assert(now);
  await patch(now, { line: "The director's own words." });
  const change = { name: "change", args: { label: "Shorter", ops: [{ op: "patch", id: "line1", patch: { line: "Mine." } }] } };
  await agents.play([{ tool: "claude", calls: [change, { name: "read", args: { ids: ["line1"] } }], say: "Yours stays." }]);
  assert.deepEqual((await say("shorter", map)).changeIds, []);
  const [refused, read] = await lastHeard();
  assert.match(refused ?? "", /read it again and leave their words in/);
  assert.match(read ?? "", /The director's own words\./);
  assert.equal((await library.find("beat", first.id, projectId))?.data.line, "The director's own words.");
});

it("changes nothing that the director's screen shows without its version, and goes on after a film that isn't there", async (t) => {
  const calls = [{ name: "change", args: { label: "Shorter", ops: [{ op: "patch", id: "line2", patch: { line: "Mine." } }] } }, { name: "find", args: { words: "x", projectId: "The Talk Show" } }];
  // Another Splicey, who has read nothing yet.
  const fresh = new Splicey(at("fresh"));
  t.after(() => fresh.close());
  const { things: [, shown], ...page } = await screen();
  const { rev: _, ...bare } = shown!;
  await agents.play([{ tool: "claude", calls: [calls[1]!], say: "No such film." }]);
  await fresh.say(context(), "find it", { ask: "splicey", step: "say", page: "p1", map: { ...page, things: [bare] } });
  await agents.play([{ tool: "claude", calls: [calls[0]!], say: "Not done." }]);
  assert.deepEqual((await fresh.say(context(), "shorter", { ask: "splicey", step: "say", page: "p1", map: { ...page, things: [bare] } })).changeIds, []);
  // A long line is cut off there, and a scene has only its name.
  const long = { ...shown!, label: `${shown!.label?.slice(0, 9)}…` };
  assert.deepEqual((await fresh.say(context(), "shorter", { ask: "splicey", step: "say", page: "p1", map: { ...page, things: [long] } })).changeIds, []);
  await agents.play([{ tool: "claude", calls: [{ name: "change", args: { label: "Colder", ops: [{ op: "patch", id: "scene1", patch: { action: "Snow." } }] } }], say: "Not done." }]);
  const card = { name: "kitchen", is: "scene", id: scene.id, rev: scene.rev, label: "Kitchen", box };
  assert.deepEqual((await fresh.say(context(), "colder", { ask: "splicey", step: "say", page: "p1", map: { ...page, things: [card] } })).changeIds, []);
  assert.match((await lastHeard())[0] ?? "", /^Read scene1 first/);
});

it("presses only what is there, with its price, and never what can't be undone", async () => {
  const map = await screen(button("shoot", { centicredits: 1875 }), button("delete-for-good", { isFinal: true }), { name: "title", is: "field", box });
  const press = (name: string, more: object = {}) => ({ name: "press", args: { name, ...more } });
  page = () => ({ isDone: false, says: "The director hasn't heard that price yet.", centicredits: 1875 });
  await agents.play([{ tool: "claude", calls: [press("nothing"), press("title"), press("delete-for-good", { price: 0 }), press("shoot"), press("[shoot]", { price: 18.75 })], say: "It costs 18.75 credits. Shall I?" }]);
  await say("shoot it", map);
  const [gone, still, final, free, dear] = await lastHeard();
  assert.match(gone ?? "", /Nothing on the director's screen is called nothing/);
  assert.match(still ?? "", /can't be pressed/);
  assert.match(final ?? "", /only the director presses it/);
  assert.match(free ?? "", /costs 18\.75 credits/);
  assert.match(dear ?? "", /hasn't heard that price yet\. It costs 18\.75 credits\./);
  assert.deepEqual(asked, [{ do: "press", name: "shoot", centicredits: 1875 }]);
});

it("goes on from the page he went to, and says so when nobody is there", async () => {
  const next: ScreenMap = { page: "/cast", title: "Everybody.", size: [100, 100], things: [button("add-somebody")] };
  page = (ask) => (ask.do === "goTo" ? { isDone: true, says: "He is there now.", map: next } : new Refused(408, "unclear", "Nobody said how it went.", undefined));
  await agents.play([{ tool: "claude", calls: [{ name: "go_to", args: { page: "/p/film1/board?scene=scene1" } }, { name: "press", args: { name: "add-somebody" } }], say: "I'm not sure that worked.\n@ add-somebody" }]);
  const answer = await say("add somebody", await screen());
  const [went, pressed] = await lastHeard();
  assert.match(went ?? "", /He is there now\.[\s\S]*Page \/cast: Everybody\.[\s\S]*\[add-somebody\]/);
  assert.match(pressed ?? "", /never said how it went\. It may be done/);
  assert.deepEqual(asked[0], { do: "goTo", page: `/p/${projectId}/board?scene=${scene.id}` });
  assert.deepEqual(answer.about, [{ name: "add-somebody" }]);
});

it("is cut short when the director says something else, and the same Claude hears that too", async () => {
  await agents.play([{ tool: "claude", when: "the long way", say: "Never said.", waitFor: "never" }, { tool: "claude", say: "Here." }]);
  const map = await screen();
  const long = say("tell me the long way", map);
  await until(async () => (await agents.requests()).length === 1, "him to be asked");
  assert.equal((await say("no, wait", map)).reply, "Here.");
  assert.deepEqual(await long, { reply: "", offers: [], about: [], changeIds: [], isCutShort: true });
  const all = await agents.requests();
  assert.equal(new Set(all.map(({ pid }) => pid)).size, 1);
});

it("does nothing a second time after the Mac stopped in the middle, and says so", async () => {
  const before = (await agents.requests()).length;
  begunBefore = newId();
  const answer = await splicey.say({ ...context(), jobId: begunBefore } as JobContext, "delete the last line", { ask: "splicey", step: "say", page: "p1", map: await screen() });
  begunBefore = undefined;
  assert.match(answer.reply, /part of it may be done already/);
  assert.deepEqual([answer.offers.length, answer.changeIds, (await agents.requests()).length], [1, [], before]);
});

it("looks at a picture by what the file is, and never at one with somebody blocked in it", async () => {
  const path = at("face.png");
  await writeFile(path, Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"));
  const face = await files.upload(path, { name: "face.png", mime: "image/png", workspace: "studio", projectId: null, rights: "cleared" });
  const small = async (id: string) => {
    const asset = (await library.find("asset", id, null))!;
    return patch(asset, { derived: { proxy: asset.data.sha256 } });
  };
  await small(face);
  const mo = await create("character", { name: "Mo", description: "Tall.", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [face], likeness: "fictional" }, newId(), null);
  const look = { tool: "claude" as const, calls: [{ name: "find", args: { words: "Mo", kind: "character" } }, { name: "look", args: { ids: ["person1"] } }], say: "Seen." };
  await agents.play([look]);
  await say("who is that?", await screen());
  assert.match((await lastHeard())[1] ?? "", /^person1:$/);
  // Who draws a front again never sees what the director brought. It would be lost without a word.
  await agents.play([{ tool: "claude", calls: [{ name: "start_job", args: { type: "face_or_side", input: { characterId: "person1", place: "front", notes: ["As in the photo."] } } }], say: "On it." }]);
  await say("this is him", await screen(), { pictures: [face] });
  assert.match((await lastHeard())[0] ?? "", /never sees the picture/);
  // What can't be looked at isn't talked about as if it had been.
  await agents.play([{ tool: "claude", say: "It's him." }]);
  await say("him again", await screen(), { pictures: [face] });
  assert.match((await agents.requests()).at(-1)?.prompt ?? "", /you see it here/);
  // A film that nobody knows the cut of could show anything.
  await writeFile(path, Buffer.concat([await readFile(path), Buffer.from([0])]));
  const film = await files.upload(path, { name: "film.png", mime: "image/png", workspace: "studio", projectId, rights: "cleared", origin: "render" });
  await agents.play([{ tool: "claude", calls: [{ name: "look", args: { ids: [film] } }], say: "Not that one." }]);
  await say("and this film?", await screen());
  assert.match((await lastHeard())[0] ?? "", /stays in ALM/);
  await patch(mo, { likeness: "blocked" });
  await agents.play([{ tool: "claude", say: "I can't see that." }]);
  await say("and him?", await screen(), { pictures: [face] });
  assert.match((await agents.requests()).at(-1)?.prompt ?? "", /you can't see that/);
  await agents.play([look]);
  await say("and now?", await screen());
  assert.match((await lastHeard())[1] ?? "", /stays in ALM/);
});

it("makes room for a new drawing where he had picked an old one, and makes people for the whole studio", async () => {
  const path = at("old.png");
  await writeFile(path, Buffer.concat([Buffer.from("iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mNk+M9QDwADhgGAWjR9awAAAABJRU5ErkJggg==", "base64"), Buffer.from([1])]));
  const old = await files.upload(path, { name: "old.png", mime: "image/png", workspace: "studio", projectId, rights: "cleared" });
  const shot = await create("shot", { sceneId: scene.id, order: "a0", title: "", prompt: "", camera: "Wide.", beatIds: [first.id], characterIds: [], params: {}, frames: 48 });
  const take = await create("take", { shotId: shot.id, number: 1, status: "ready", assetId: old, recipe: { provider: "codex", model: "image_generation", prompt: "Karen stirs.", params: {}, referenceAssetIds: [] } });
  await patch(shot, { pickedTakeId: take.id });
  const guy = { name: "Lou", description: "Short.", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional" };
  await agents.play([{ tool: "claude", calls: [{ name: "start_job", args: { type: "draw", input: { shotIds: [shot.id], change: "At night." } } }, { name: "change", args: { label: "Somebody new", ops: [{ op: "create", kind: "character", data: guy }] } }], say: "Drawing it." }]);
  const { changeIds } = await say("at night, and with a guy called Lou", await screen());
  assert.match((await lastHeard())[0] ?? "", /^Started 1 drawing/);
  assert.equal(changeIds.length, 2);
  assert.equal((await library.find("shot", shot.id, projectId))?.data.pickedTakeId, undefined);
  assert.equal((await library.studio()).filter((one) => one.kind === "character" && one.data.name === "Lou").length, 1);
});

it("keeps what is only for the page out of his words, and shows what he said last", () => {
  assert.equal(shownOf(["Looking at the picture.", "It's the mouth.\n@ face\n>"]), "It's the mouth.");
  assert.equal(shownOf(["Looking at the picture.", ""]), "Looking at the picture.");
  const names = new Names(() => "asset");
  const id = newId();
  names.of(id);
  assert.deepEqual(forThePage("Pick one.\n> This one [pic1]\n> b\n> c\n> d", names, undefined), { offers: [{ label: "This one", assetId: id }, { label: "b" }, { label: "c" }], about: [] });
  assert.deepEqual(names.long({ ids: ["pic1", "pic2"], note: "leave pic1 alone" }), { ids: [id, "pic2"], note: "leave pic1 alone" });
  assert.deepEqual(names.long({ voices: { pic1: "low" } }), { voices: { [id]: "low" } });
});

it("never hears of anything in the private workspace", async () => {
  const hidden = newId();
  const film = await library.find("project", projectId, null);
  assert(film);
  await create("project", { ...film.data, title: "Hush now", workspace: "private" }, hidden);
  const secret = await create("scene", { order: "a0", title: "The secret kitchen", status: "open", action: "", sound: "" }, newId(), hidden);
  await agents.play([{ tool: "claude", calls: [{ name: "find", args: { words: "secret" } }, { name: "find", args: { words: "hush" } }, { name: "read", args: { id: secret.id } }, { name: "read", args: { id: hidden } }], say: "Nothing there." }]);
  await say("what is in the other film?", await screen());
  const [request] = await agents.requests();
  const all = [request?.prompt, ...(request?.heard ?? [])].join("\n");
  assert.equal(request?.heard.length, 4);
  assert.doesNotMatch(all, /secret kitchen|Hush now/i);

  // A job about something else, such as a kit, finds nothing in such a film either. One that stays here does.
  const titles = async (): Promise<string[]> => (await library.project(hidden)).flatMap((one) => (one.kind === "scene" ? [one.data.title] : []));
  assert.deepEqual(await titles(), []);
  assert.deepEqual(await stayingHere({ provider: "ollama" }, titles), ["The secret kitchen"]);
});

it("closes", () => splicey.close());
