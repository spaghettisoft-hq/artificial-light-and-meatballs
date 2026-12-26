// The check before the shoot: real pictures from FFmpeg, the real API and the real worker, and a pretend Ollama on this machine.
import assert from "node:assert/strict";
import { writeFile } from "node:fs/promises";
import { after, beforeEach, describe, it, mock } from "node:test";
import { ffmpeg } from "../../../engines/tool.ts";
import { Files } from "../src/files.ts";
import { sceneMark } from "../../web/src/production/scene-mark.ts";
import { freeDrawings } from "../../web/src/production/drawing.ts";
import { type DataOf, inspectResult, type InspectResult, MOST_FINDINGS, newId, parseEntities, previsMark, syncResponse } from "../../web/src/protocol/index.ts";
import { measure } from "../src/inspect/pixels.ts";
import { atMost } from "../src/jobs/inspect.ts";
import { Reading } from "../src/reading.ts";
import { fakeAgents } from "./fake-agents.ts";
import { until } from "./fake-api.ts";
import { fakeService, json } from "./fake-service.ts";
import { kitchen, paint, pretendDrawer, ROOM } from "./set.ts";
import { openStudio } from "./studio.ts";

/** What the program on this machine has, whether each can look, and what it says about each question. */
let models = ["llava:13b"];
let blind = new Set<string>();
let says: (prompt: string) => object = () => ({ findings: [] });
const { url, heard } = await fakeService(({ method, body }, response) => {
  if (method === "GET") return json(response, 200, { data: models.map((id) => ({ id })) });
  const { model } = JSON.parse(body) as { model: string };
  if (blind.has(model)) return json(response, 400, { error: "Model does not support images. Please use a model that does." });
  json(response, 200, { choices: [{ message: { content: JSON.stringify(says(body)) }, finish_reason: "stop" }] });
});
const real = globalThis.fetch;
const outside: string[] = [];
mock.method(globalThis, "fetch", (input: string | URL | Request, init?: RequestInit) => {
  const address = input instanceof Request ? input.url : String(input);
  if (address.startsWith("http://127.0.0.1:11434")) return real(address.replace("http://127.0.0.1:11434", url), init);
  if (new URL(address).hostname === "127.0.0.1" && !/:1234$/.test(new URL(address).origin)) return real(input, init);
  if (!/:1234$/.test(new URL(address).origin)) outside.push(address);
  return Promise.reject(new TypeError("fetch failed"));
});
after(() => mock.restoreAll());
beforeEach(() => {
  models = ["llava:13b"];
  blind = new Set();
  says = () => ({ findings: [] });
  heard.length = 0;
});
const questions = () => heard.filter(({ method, body }) => method === "POST" && body.includes("data:image/")).map(({ body }) => JSON.parse(body) as { model: string; messages: { content: unknown }[] });
const picturesIn = (question: object): number => JSON.stringify(question).split("data:image/").length - 1;

const studio = await openStudio(undefined, "produce=0,pitch=0,crew=0");
const { at, http, library, create, patch, upload, projectId, run } = studio;
const agents = await fakeAgents(at("agents"));

const resultOf = (job: DataOf<"job">): InspectResult => {
  assert.equal(job.status, "succeeded", job.error);
  assert.equal(job.paid, undefined);
  return inspectResult.parse(job.result);
};
const codes = ({ findings }: InspectResult): string[] => findings.map(({ code }) => code);
const picture = async (source: string, filter = ""): Promise<string> => paint(at(`${newId()}.png`), source, filter);

describe("what is measured in a picture", () => {
  const { signal } = new AbortController();
  const bars = async (source: string, filter = "") => (await measure(await picture(source, filter), signal)).bars;

  it("finds black bars, on every side they can be", async () => {
    assert.deepEqual(await bars("testsrc2=s=1280x540", "pad=1280:720:0:90:black"), ["top", "bottom"]);
    assert.deepEqual(await bars("testsrc2=s=960x720", "pad=1280:720:160:0:black"), ["left", "right"]);
    assert.deepEqual(await bars("testsrc2=s=1100x600", "pad=1280:720:90:60:black"), ["top", "bottom", "left", "right"]);
    assert.deepEqual(await bars("testsrc2=s=1280x690", "pad=1280:720:0:0:black"), ["bottom"]);
    // A film's own bars lose their pure black when they are saved with losses.
    const jpeg = at("bars.jpg");
    await ffmpeg(["-i", await picture("testsrc2=s=1280x540", "pad=1280:720:0:90:0x0a0a0a"), "-q:v", "12", jpeg]);
    assert.deepEqual((await measure(jpeg, signal)).bars, ["top", "bottom"]);
  });

  it("takes no dark picture for one with bars", async () => {
    assert.deepEqual(await bars("testsrc2=s=1280x720"), []);
    // A lamp in the night, whose light fades out before the edge.
    assert.deepEqual(await bars("color=black:s=640x360", "geq=lum='255*exp(-((X-320)*(X-320)+(Y-180)*(Y-180))/9000)':cb=128:cr=128"), []);
    // A dark floor under somebody.
    assert.deepEqual(await bars("color=black:s=640x360", "geq=lum='if(lt(Y,300-X/8),140,0)':cb=128:cr=128"), []);
    const black = await measure(await picture("color=black:s=640x360"), signal);
    assert.deepEqual([black.isBlack, black.bars], [true, []]);
  });
});

it("measures any picture of the film, and says what is wrong with it in a sentence", async () => {
  const clean = await upload(await picture("testsrc2=s=1280x720"), { mime: "image/png" });
  const boxed = await upload(await picture("testsrc2=s=1280x540", "pad=1280:720:0:90:black"), { mime: "image/png", name: "boxed" });
  const square = await upload(await picture("testsrc2=s=1024x1024"), { mime: "image/png", name: "square" });
  const small = await upload(await picture("testsrc2=s=320x180"), { mime: "image/png", name: "small" });
  assert.deepEqual(resultOf(await run("inspect", { assetIds: [clean] })), { findings: [] });
  const { findings, marks, lookedBy } = resultOf(await run("inspect", { assetIds: [clean, boxed, square, small] }));
  assert.deepEqual(findings.map(({ code, severity, assetId, message }) => [code, severity, assetId, message]), [
    ["blackBorders", "error", boxed, "“boxed” has black bars at the top and the bottom, and they would be in the film."],
    ["wrongShape", "warn", square, "“square” is 1024 × 1024, and the film is 16:9, so part of it is cropped away."],
    ["tooSmall", "warn", small, "“small” is only 320 × 180 pixels, so a take that starts from it is soft."],
  ]);
  assert.deepEqual([marks, lookedBy], [undefined, undefined]);
  assert.equal(questions().length, 0, "Nobody was asked.");
  await ffmpeg(["-f", "lavfi", "-i", "sine=d=1", at("tone.wav")]);
  const tone = await upload(at("tone.wav"), { mime: "audio/wav", name: "tone" });
  assert.equal((await run("inspect", { assetIds: [tone] })).error, "tone isn't a picture, so it can't be checked.");
});

for (const workspace of ["studio", "private"] as const) {
  it(`checks every scene of a ${workspace} film for nothing, without changing one of them`, async () => {
    const film = newId();
    await create("project", { type: "commercial", title: "Soup", stage: "board", workspace, fps: 24, aspect: "16:9", archived: false }, film);
    const set = await kitchen(studio, film, workspace);
    const sceneIds = [set.second.scene.id, set.first.scene.id];
    const check = async (input: object = {}) => resultOf(await run("inspect", { sceneIds, ...input }, { project: film }));

    // Nothing is drawn yet, and every still has a frame in 3D to be drawn from.
    const bare = await check();
    assert.deepEqual(bare.findings.map(({ code, sceneId, fix }) => [code, sceneId, fix?.kind, fix?.label, fix?.shotId]), [
      ["missingStill", set.first.scene.id, "rechain", "Draw Still 1", set.shots[0]?.id],
      ["missingStill", set.second.scene.id, "rechain", "Draw Still 2", set.shots[1]?.id],
      ["missingStill", set.second.scene.id, "rechain", "Draw Still 3", set.shots[2]?.id],
    ]);
    const now = await set.now();
    assert.deepEqual(bare.marks, Object.fromEntries([set.first.scene, set.second.scene].map((scene) => [scene.id, sceneMark(now, now.get("scene", scene.id)!)])));

    // A page has more in its store than the worker reads, and both have to come to the same.
    const page = new Reading(await library.everything([film, projectId]));
    assert.deepEqual([set.first.scene, set.second.scene].map(({ id }) => sceneMark(page, page.get("scene", id)!)), [set.first.scene, set.second.scene].map(({ id }) => bare.marks?.[id]));

    // Nobody draws for a private film today, so its stills are put there by hand, from the very same recipes.
    if (workspace === "studio") {
      await pretendDrawer(studio, agents, 3);
      for (const job of await (await set.draw(set.shots)).ended()) assert.equal(job.status, "succeeded", job.error);
    } else {
      const drawings = freeDrawings(now, film, set.shots, set.shots.map(() => newId()));
      for (const { shotId, takeId, recipe } of drawings) {
        const assetId = await upload(await picture("testsrc2=s=1280x720"), { mime: "image/png", workspace, projectId: film, origin: "generated" });
        await create("take", { shotId, number: 1, assetId, recipe, status: "ready" }, takeId, film);
      }
    }
    const takesBefore = JSON.stringify((await set.now()).list("take"));
    assert.deepEqual((await check()).findings, []);
    assert.equal(questions().length, 0, "Without a provider nobody is asked.");

    // With a model on this machine, each still is held against its frame in 3D and the first still of the set.
    says = (body) => (body.includes("Still 2") ? { findings: [{ kind: "place", isSerious: true, what: "The window on the left wall is gone" }, { kind: "cast", isSerious: false, what: "Bob wears a red sweater." }] } : { findings: [] });
    const seen = await check({ provider: "ollama" });
    assert.equal(seen.lookedBy, "llava:13b");
    assert.deepEqual(questions().map(picturesIn), [2, 3, 3]);
    assert.match(JSON.stringify(questions()[1]), /1\. The still to check, Still 2\\n2\. The 3D staging of this very frame\\n3\. Still 1, the first still of the set/);
    assert.match(JSON.stringify(questions()[1]), /It has a window in the left wall, as seen from the front/);
    assert.deepEqual(seen.findings.map(({ code, severity, message, fix }) => [code, severity, message, fix?.kind, fix?.label]), [
      ["placeDrift", "warn", "Still 2 of “Lunch”: The window on the left wall is gone.", "rechain", "Re-chain Still 2"],
      ["castDrift", "info", "Still 2 of “Lunch”: Bob wears a red sweater.", "rechain", "Re-chain Still 2"],
    ]);

    // One that can only read is passed over for one that can look. When none can, the rest of the check still counts.
    models = ["llama5:8b", "llava:13b"];
    blind = new Set(["llama5:8b"]);
    heard.length = 0;
    assert.equal((await check({ provider: "ollama" })).lookedBy, "llava:13b");
    assert.deepEqual(questions().map(({ model }) => model), ["llama5:8b", "llava:13b", "llava:13b", "llava:13b"]);
    models = ["llama5:8b"];
    const { previs } = (await library.find("scene", set.first.scene.id, film))!.data;
    const trouble = [{ kind: "outOfFrame", thing: "hero", from: 0, to: 40, what: "Karen out of frame on frames 0–40", fix: "Pick a wider size." }, { kind: "cameraInWall", from: 41, to: 60, what: "the camera goes through the left wall on frames 41–60", fix: "Pick a longer lens." }] as const;
    await patch((await library.find("scene", set.first.scene.id, film))!, { previs: { ...previs!, diagnostics: [...trouble] } });
    const blindly = await check({ provider: "ollama" });
    assert.deepEqual(blindly.findings.map(({ code, severity }) => [code, severity]), [["outOfFrame", "warn"], ["cameraInWall", "error"], ["notLookedAt", "info"]]);
    assert.equal(blindly.findings[1]?.message, "The camera goes through the left wall on frames 41–60. Pick a longer lens.");
    assert.match(blindly.findings[2]?.message ?? "", /^llama5:8b, the local model in Ollama, can't look at pictures\. Pick one there that can.* So the stills were only measured\.$/);
    assert.equal(blindly.lookedBy, undefined);
    // Neither does a program that isn't running break it.
    const away = await check({ provider: "lmstudio" });
    assert.match(away.findings.at(-1)?.message ?? "", /^LM Studio can't be reached/);

    // Another shot in 3D: first it has to be filmed, and then the still is behind. Lines without a frame are named.
    const scene = async (id: string) => (await library.find("scene", id, film))!;
    const spec = { ...ROOM, shot: { ...ROOM.shot, framing: { size: "CU" as const } } };
    await patch(await scene(set.first.scene.id), { previs: { ...previs!, spec } });
    const turned = await check();
    assert.deepEqual(turned.findings.map(({ code, fix }) => [code, fix?.kind, fix?.label]), [["oldPrevis", "rerenderPrevis", "Re-render 3D"]]);
    assert.notDeepEqual(turned.marks, seen.marks, "The page can tell that it was another scene.");
    await patch(await scene(set.first.scene.id), { previs: { ...previs!, spec, mark: previsMark(spec) } });
    const lunch = (await scene(set.second.scene.id)).data.previs!;
    await patch(await scene(set.second.scene.id), { previs: { ...lunch, keyframeAssetIds: lunch.keyframeAssetIds!.slice(0, 1), keyframeFrames: [0] } });
    const refilmed = await check();
    assert.deepEqual(refilmed.findings.map(({ code, sceneId, fix }) => [code, sceneId, fix?.kind]), [["staleStill", set.first.scene.id, "rechain"], ["missingKeyframe", set.second.scene.id, "addKeyframe"]]);
    assert.equal(refilmed.findings[1]?.beatId, set.shots[2]?.data.beatIds[0]);

    // It only ever looks.
    assert.equal(JSON.stringify((await set.now()).list("take")), takesBefore);
    // And none of it was paid for, or left this machine.
    const { entities } = await http.json(syncResponse, `/api/sync?scope=project&project=${film}`);
    const jobs = parseEntities(entities).filter((one) => one.kind === "job" && one.data.type === "inspect");
    assert(jobs.length >= 8 && jobs.every((one) => one.kind === "job" && one.data.paid === undefined));
    assert.deepEqual(parseEntities(entities).filter(({ kind }) => kind === "approval"), []);
    const { caps } = (await (await real(`${studio.api}/api/providers/caps`)).json()) as { caps: { spentHundredths: number; reservedHundredths: number }[] };
    assert(caps.length > 0 && caps.every(({ spentHundredths, reservedHundredths }) => spentHundredths === 0 && reservedHundredths === 0));
    assert.deepEqual(outside, []);
  });
}

it("says that a still is behind once the first one of its set is another, and that a line has only its rough frame", async () => {
  const film = newId();
  await create("project", { type: "commercial", title: "Soup", stage: "board", workspace: "studio", fps: 24, aspect: "9:16", archived: false }, film);
  const set = await kitchen(studio, film);
  await pretendDrawer(studio, agents, 3);
  for (const job of await (await set.draw(set.shots.slice(0, 2))).ended()) assert.equal(job.status, "succeeded", job.error);
  for (const job of await (await set.draw(set.shots.slice(0, 1))).ended()) assert.equal(job.status, "succeeded", job.error);
  const [third] = set.shots.slice(2);
  const beat = (await library.find("beat", third?.data.beatIds[0] ?? "", film))!;
  await patch(beat, { frameAssetId: set.second.keyframes[1]! });
  const { findings } = resultOf(await run("inspect", { sceneIds: [set.first.scene.id, set.second.scene.id] }, { project: film }));
  assert.deepEqual(findings.map(({ code, message, fix }) => [code, message, fix?.label]), [
    ["wrongShape", "Still 1 of “Breakfast” is 1280 × 720, and the film is 9:16, so part of it is cropped away.", "Draw Still 1 again"],
    ["staleStill", "Still 2 of “Lunch” was drawn before Still 1 changed, so the room may not match.", "Re-chain Still 2"],
    ["unstyledBeat", "Still 3 of “Lunch” is only the rough frame in 3D, and not drawn in the look of the film.", "Draw Still 3"],
    ["wrongShape", "Still 2 of “Lunch” is 1280 × 720, and the film is 9:16, so part of it is cropped away.", "Re-chain Still 2"],
    // The rough frame is what the film shows there, so it is measured as well.
    ["wrongShape", "The picture of a line in “Lunch” is 640 × 360, and the film is 9:16, so part of it is cropped away.", undefined],
    ["tooSmall", "The picture of a line in “Lunch” is only 640 × 360 pixels, so a take that starts from it is soft.", undefined],
  ]);
});

it("measures the pictures that he brought, and offers no drawing in their place", async () => {
  const film = newId();
  await create("project", { type: "commercial", title: "Mine", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false }, film);
  const mine = async (source: string, filter = "") => upload(await picture(source, filter), { mime: "image/png", projectId: film, origin: "import" });
  const [boxed, small, hidden] = [await mine("testsrc2=s=1280x540", "pad=1280:720:0:90:black"), await mine("testsrc2=s=320x180"), await mine("testsrc2=s=64x64")];
  const scene = (order: string, title: string, more: Partial<DataOf<"scene">> = {}) => create("scene", { order, title, status: "open", action: "He waits.", sound: "", ...more }, newId(), film);
  const line = (sceneId: string, order: string, more: Partial<DataOf<"beat">> = {}) => create("beat", { sceneId, order, speaker: "Mo", line: "Well.", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [], ...more }, newId(), film);
  const porch = await scene("a0", "Porch", { frameAssetId: boxed });
  await line(porch.id, "a0");
  const own = await line(porch.id, "a1", { frameAssetId: small });
  // Every line has a picture of its own, so nobody sees the scene's.
  const yard = await scene("a1", "Yard", { frameAssetId: hidden });
  await line(yard.id, "a0", { frameAssetId: small });
  // Without a line there is only the scene's own, and that is a rough frame.
  const rough = await upload(await picture("testsrc=s=1280x720"), { mime: "image/png", projectId: film, origin: "render" });
  const space = await scene("a2", "Space", { frameAssetId: rough });
  const { findings } = resultOf(await run("inspect", { sceneIds: [porch.id, yard.id, space.id] }, { project: film }));
  assert.deepEqual(findings.map(({ code, sceneId, beatId, assetId, message, fix }) => [code, sceneId, beatId, assetId, message, fix?.kind]), [
    ["tooSmall", porch.id, own.id, small, "The picture of a line in “Porch” is only 320 × 180 pixels, so a take that starts from it is soft.", undefined],
    ["blackBorders", porch.id, undefined, boxed, "The picture of “Porch” has black bars at the top and the bottom, and they would be in the film.", undefined],
    ["tooSmall", yard.id, findings[2]?.beatId, small, "The picture of a line in “Yard” is only 320 × 180 pixels, so a take that starts from it is soft.", undefined],
    ["unstyledBeat", space.id, undefined, rough, "“Space” is only a rough frame in 3D, and not drawn in the look of the film.", "redraw"],
  ]);
  // The same once it has a shot.
  await create("shot", { sceneId: space.id, order: "a0", beatIds: [], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 48 }, newId(), film);
  assert.deepEqual(codes(resultOf(await run("inspect", { sceneIds: [space.id] }, { project: film }))), ["unstyledBeat"]);
});

it("says which picture can’t be opened, and keeps what it knows of the others", async () => {
  await writeFile(at("broken.png"), "not a picture");
  const broken = await upload(at("broken.png"), { mime: "image/png", name: "broken" });
  const small = await upload(await picture("testsrc2=s=320x180"), { mime: "image/png", name: "small" });
  const gone = await upload(await picture("testsrc2=s=1280x720"), { mime: "image/png", name: "gone" });
  // The file is lost from the disk, and ALM still has its name.
  const lost = (await library.find("asset", gone, null))!.data.sha256;
  await until(async () => (await library.find("asset", gone, null))?.data.derived.proxy, "its copy");
  const { download } = Files.prototype;
  const broke = mock.method(Files.prototype, "download", function (this: Files, ...call: Parameters<Files["download"]>) {
    return call[0] === lost ? Promise.reject(new Error("A file changed on its way here.")) : download.apply(this, call);
  });
  says = () => ({ findings: [{ kind: "other", isSerious: true, what: "A hand has six fingers." }] });
  const { findings, lookedBy } = resultOf(await run("inspect", { assetIds: [broken, gone, small], provider: "ollama" }));
  broke.mock.restore();
  assert.deepEqual(findings.map(({ code, assetId }) => [code, assetId]), [["unreadable", broken], ["unreadable", gone], ["tooSmall", small], ["otherFlaw", small]]);
  assert.equal(lookedBy, "llava:13b");
  assert.equal(questions().length, 1, "Nobody was shown the other two.");
});

it("keeps the worst when there is more to say than an answer holds, in the order of the film", () => {
  const finding = (id: string, severity: "error" | "warn" | "info") => ({ id, code: "otherFlaw", severity, message: "Something." }) as const;
  const all = [finding("a", "info"), finding("b", "warn"), finding("c", "error"), finding("d", "warn"), finding("e", "error")];
  assert.deepEqual(atMost(all, 9), all);
  assert.deepEqual(atMost(all, 3).map(({ id }) => id), ["b", "c", "e"]);
  const many = Array.from({ length: 2_400 }, (_, index) => finding(String(index), index % 2 ? "warn" : "info"));
  assert.equal(inspectResult.safeParse({ findings: atMost(many, MOST_FINDINGS) }).success, true);
});

it("is refused for somebody outside, and says when a scene is gone", async () => {
  const send = (input: object): Promise<string> => http.send("/api/jobs", { method: "POST", json: { id: newId(), type: "inspect", projectId, input } }).then(() => "", (error: { code?: string }) => error.code ?? "");
  const scene = await create("scene", { order: "a0", title: "Alone", status: "open", action: "He waits.", sound: "" });
  for (const provider of ["claude", "openai", "higgsfield"]) assert.equal(await send({ sceneIds: [scene.id], provider }), "needs_approval");
  assert.equal(await send({ sceneIds: [] }), "invalid_data");
  assert.deepEqual(codes(resultOf(await run("inspect", { sceneIds: [scene.id] }))), ["missingStill"]);
  assert.equal((await run("inspect", { sceneIds: [newId()] })).error, "That scene isn't in ALM any more.");
});
