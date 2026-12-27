// The jobs against the real API and a throwaway database.
import assert from "node:assert/strict";
import { readdir, readFile, writeFile } from "node:fs/promises";
import { it } from "node:test";
import { FileCache } from "../../../engines/cache.ts";
import { probe } from "../../../engines/media/probe.ts";
import { makeProxy } from "../../../engines/media/proxy.ts";
import { ffmpeg, ffprobe } from "../../../engines/tool.ts";
import { Listener } from "../../../engines/voice/listener.ts";
import { Speaker } from "../../../engines/voice/speaker.ts";
import { appleSound, TILED, TURNED } from "../../../engines/test/apple.ts";
import { numberedClip } from "../../../engines/test/helpers.ts";
import { buildFilm } from "../../web/src/film/index.ts";
import { newId, parseEntities, rankBetween, syncResponse } from "../../web/src/protocol/index.ts";
import type { Provenance } from "../../web/src/protocol/index.ts";
import { Stacks } from "../src/crew/stacks.ts";
import { Splicey } from "../src/splicey/splicey.ts";
import { askForMissingCopies } from "../src/backfill.ts";
import { Refused } from "../src/http.ts";
import type { JobContext } from "../src/job.ts";
import { voice } from "../src/jobs/voice.ts";
import { Writes } from "../src/writes.ts";
import { until } from "./fake-api.ts";
import { openStudio } from "./studio.ts";

const { api, at, folder, http, library, files, projectId, patch, create, upload, derived, ask, run } = await openStudio();

// Everything shared is made before the first test. Node may tidy up as soon as no test is waiting.
/** Runs a voice job with nothing between it and its input. It fails if a word is spoken. */
function runHere(input: object, project: string | null): Promise<unknown> {
  const speaker = { speak: () => assert.fail("It spoke."), about: async () => ({ voices: [], controls: {} }) } as unknown as Speaker;
  const signal = new AbortController().signal;
  const ctx: JobContext = {
    http, library, files, speaker, listener: new Listener(), audio: {} as JobContext["audio"], stacks: new Stacks(folder), splicey: new Splicey(folder), sections: new FileCache(at("sections")), signal, projectId: project, jobId: newId(), attempt: 1, lease: "", folder, providers: new Map(), confirmedProviders: new Set(),
    writes: new Writes(library, newId(), { signal }), confirm: async () => undefined, progress: () => undefined, handOver: () => undefined, drawUntil: 80,
  };
  return voice.run(ctx, input as Record<string, unknown>);
}

const sceneId = newId();
await create("scene", { order: "a0", title: "Kitchen", status: "open", action: "", sound: "" }, sceneId);
let order: string | null = null;
const beat = (line: string, speaker = "Karen") =>
  create("beat", { sceneId, order: (order = rankBetween(order, null)), speaker, line, action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] });
const heart = { engine: "scratch", voiceId: "af_heart", speed: 1 };

/** What the worker keeps on this Mac. The folder is only there once something is in it. */
const kept = (): Promise<string[]> => readdir(at("work/downloads")).catch(() => []);

it("prepares a video and makes no jobs for the copies", async () => {
  const id = await upload(await numberedClip(at("clip.mp4"), { frames: 60, tone: true, width: 640, height: 360 }), { mime: "video/mp4" });
  const { data, updatedBy } = await derived(id);
  assert.deepEqual([data.width, data.height, data.frames, data.fps, data.durationMs], [640, 360, 60, 24, 2500]);
  assert.deepEqual(Object.keys(data.derived).sort(), ["peaks", "poster", "proxy", "sound", "strip"]);
  assert.deepEqual(updatedBy, { type: "agent", name: "test-worker" });
  const peaks = (await (await http.send(`/media/${data.derived.peaks}`)).json()) as { perSecond: number; values: number[] };
  assert.equal(peaks.perSecond, 100);
  const assets = (await library.project(projectId)).filter(({ kind }) => kind === "asset");
  assert.equal(assets.length, 1);
});

it("never stores the sound of a silent-only clip anywhere", async () => {
  const id = await upload(await numberedClip(at("private.mp4"), { frames: 30, tone: true }), { mime: "video/mp4", silentOnly: true });
  const { data } = await derived(id);
  assert.deepEqual(Object.keys(data.derived).sort(), ["poster", "proxy", "strip"]);
  for (const [use, sha] of Object.entries(data.derived)) {
    await writeFile(at(use), Buffer.from(await (await http.send(`/media/${sha}`)).arrayBuffer()));
    const { streams } = (await ffprobe(["-show_streams", at(use)])) as { streams: { codec_type: string }[] };
    assert(streams.every((one) => one.codec_type === "video"), use);
  }
  await assert.rejects(http.send(`/media/${data.sha256}`), (error) => error instanceof Refused && error.status === 403);
  assert(!(await kept()).some((name) => name.startsWith(data.sha256)), "The original doesn't stay on this Mac.");
});

it("gives older files the copies they lack, once", async () => {
  const old = await derived(await upload(await numberedClip(at("old.mp4"), { frames: 24, tone: true, width: 320, height: 180 }), { mime: "video/mp4" }));
  const mute = await derived(await upload(await numberedClip(at("mute-old.mp4"), { frames: 25, width: 320, height: 180 }), { mime: "video/mp4" }));
  await writeFile(at("old.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 30 20"/>');
  const drawing = await derived(await upload(at("old.svg"), { mime: "image/svg+xml" }));
  // As they were before there were such copies.
  const { sound, ...before } = old.data.derived;
  assert(sound);
  await patch(old, { derived: before });
  await patch(drawing, { derived: {} });

  const asked = await askForMissingCopies(http, library, new AbortController().signal);
  assert.equal(asked, 2, "Only the drawing, and the video that has sound and lacks the copy.");
  const now = await until(async () => {
    const asset = await library.find("asset", old.id, null);
    return asset?.data.derived.sound !== undefined && asset;
  }, "the sound of an old video");
  assert.deepEqual(now.data.derived, old.data.derived);
  assert.deepEqual((await derived(drawing.id)).data.derived, drawing.data.derived);
  assert.equal((await library.find("asset", mute.id, null))?.data.derived.sound, undefined);
  assert.equal(await askForMissingCopies(http, library, new AbortController().signal), 0);
});

it("prepares a logo drawn as an SVG, and an Apple sound", async () => {
  await writeFile(at("logo.svg"), '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 40 20"><circle cx="20" cy="10" r="9"/></svg>');
  const logo = await derived(await upload(at("logo.svg"), { mime: "image/svg+xml" }));
  assert.deepEqual([logo.data.width, logo.data.height], [1920, 960]);
  const mimeOf = async (sha: string | undefined) => (await http.send(`/media/${sha}`)).headers.get("content-type");
  assert.deepEqual([await mimeOf(logo.data.derived.proxy), await mimeOf(logo.data.derived.poster)], ["image/webp", "image/webp"]);

  await ffmpeg(["-f", "lavfi", "-i", "sine=frequency=440:sample_rate=48000:duration=2", at("ping.wav")]);
  const ping = await derived(await upload(await appleSound(at("ping.wav"), at("ping.caf")), { mime: "audio/x-caf" }));
  assert.deepEqual(Object.keys(ping.data.derived).sort(), ["peaks", "proxy"]);
  assert.equal(ping.data.durationMs, 2000);
  assert.equal(await mimeOf(ping.data.derived.proxy), "audio/mp4");
});

/** Lets the worker, which runs in this process, take this machine for another. */
async function onLinux<T>(work: () => Promise<T>): Promise<T> {
  const real = process.platform;
  Object.defineProperty(process, "platform", { value: "linux" });
  try {
    return await work();
  } finally {
    Object.defineProperty(process, "platform", { value: real });
  }
}

/** What became of an iPhone photo: its size and the size of its copy, or what the director was told. */
async function preparePhoto(name: string, photo: Buffer): Promise<(number | undefined)[] | string | undefined> {
  await writeFile(at(name), photo);
  const id = await upload(at(name), { mime: "image/heic" });
  const job = await run("derive", { assetId: id });
  if (job.status === "failed") return job.error;
  const { data } = await derived(id);
  await writeFile(at("copy.webp"), Buffer.from(await (await http.send(`/media/${data.derived.proxy}`)).arrayBuffer()));
  const { picture } = await probe(at("copy.webp"));
  return [data.width, data.height, picture?.width, picture?.height];
}

const NO_HEIC = "This computer can't open that HEIC photo. Save it as a JPEG or PNG and add that file instead.";

it("stands an iPhone photo upright and keeps all its tiles, or asks for another file", async () => {
  // The bytes differ, because the same file is only prepared once.
  const again = (photo: Buffer): Buffer => Buffer.concat([photo, Buffer.from("\0\0\0\u0008free")]);
  const seen = [await preparePhoto("held.heic", TURNED), await preparePhoto("tiled.heic", TILED)];
  const elsewhere = await onLinux(async () => [await preparePhoto("held-2.heic", again(TURNED)), await preparePhoto("tiled-2.heic", again(TILED))]);
  const wanted = [[200, 400, 200, 400], [1200, 600, 1200, 600]];
  if (process.platform === "darwin") assert.deepEqual(seen, wanted);
  for (const [index, one] of [...seen, ...elsewhere].entries()) if (one !== NO_HEIC) assert.deepEqual(one, wanted[index % 2]);
  assert.equal(await onLinux(() => preparePhoto("broken.heic", Buffer.from("This is no photo."))), NO_HEIC);
});

it("prepares an Apple sound without a Mac, and asks for another file when it can't", async () => {
  await ffmpeg(["-f", "lavfi", "-i", "sine=frequency=330:sample_rate=48000:duration=2", "-c:a", "pcm_s16be", at("plain.caf")]);
  const broken = await readFile(at("plain.caf"));
  broken.write("zzzz", broken.indexOf("lpcm"), "latin1");
  await writeFile(at("broken.caf"), broken);
  await onLinux(async () => {
    const { data } = await derived(await upload(at("plain.caf"), { mime: "audio/x-caf" }));
    assert.equal(data.durationMs, 2000);
    const job = await run("derive", { assetId: await upload(at("broken.caf"), { mime: "audio/x-caf" }) });
    assert.equal(job.error, "This computer can't open that CAF sound. Save it as a WAV, M4A or MP3 and add that file instead.");
  });
});

it("ends with silent copies when a clip turns silent-only while it is prepared", async () => {
  const id = await upload(await numberedClip(at("late.mp4"), { frames: 2400, tone: true, width: 1280, height: 720 }), { mime: "video/mp4" });
  const asset = await library.find("asset", id, null);
  assert(asset);
  await until(async () => (await kept()).some((name) => name.startsWith(asset.data.sha256) && !name.includes("part")), "the download");
  await patch(asset, { silentOnly: true });
  const { data } = await derived(id);
  assert.deepEqual(Object.keys(data.derived).sort(), ["poster", "proxy", "strip"]);
  await writeFile(at("late-proxy.mp4"), Buffer.from(await (await http.send(`/media/${data.derived.proxy}`)).arrayBuffer()));
  const { streams } = (await ffprobe(["-show_streams", at("late-proxy.mp4")])) as { streams: { codec_type: string }[] };
  assert.deepEqual(streams.map((one) => one.codec_type), ["video"]);
  assert(!(await kept()).some((name) => name.startsWith(data.sha256)));
});

it("replaces audible copies when a clip that was prepared becomes silent-only", async () => {
  const id = await upload(await numberedClip(at("was-loud.mp4"), { frames: 26, tone: true }), { mime: "video/mp4" });
  const loud = await derived(id);
  assert(loud.data.derived.peaks);
  // The API clears the copies and asks for new ones by itself.
  await patch(loud, { silentOnly: true });
  const { data } = await derived(id);
  assert.deepEqual(Object.keys(data.derived).sort(), ["poster", "proxy", "strip"]);
  assert.notEqual(data.derived.proxy, loud.data.derived.proxy);
  assert(!(await kept()).some((name) => name.startsWith(data.sha256)));
});

it("describes the steady version of an uneven clip", async () => {
  await ffmpeg(["-i", at("clip.mp4"), "-an", "-vf", "select='not(eq(mod(n,9),4))'", "-fps_mode", "vfr", "-c:v", "libx264", at("uneven.mp4")]);
  const { data } = await derived(await upload(at("uneven.mp4"), { mime: "video/mp4" }));
  assert.deepEqual([data.frames, data.fps, data.durationMs], [60, 24, 2500]);
});

it("gives a clip that never had sound a copy that can be served", async () => {
  // A plain picture encodes to the same bytes every time, so its copy could equal the original.
  await ffmpeg(["-f", "lavfi", "-i", "color=black:s=320x180:r=24:d=1", at("black.mp4")]);
  const { picture } = await probe(at("black.mp4"));
  assert(picture);
  await makeProxy(at("black.mp4"), at("mute.mp4"), picture, { silent: false });
  const { data } = await derived(await upload(at("mute.mp4"), { mime: "video/mp4", silentOnly: true }));
  assert.notEqual(data.derived.proxy, data.sha256);
  assert.equal((await http.send(`/media/${data.derived.proxy}`)).status, 200);
  await assert.rejects(http.send(`/media/${data.sha256}`), Refused);
});

it("says plainly when it can't read a file", async () => {
  await writeFile(at("notes.mp4"), "These are only words.");
  const id = await upload(at("notes.mp4"), { mime: "video/mp4" });
  const job = await run("derive", { assetId: id });
  assert.equal(job.status, "failed");
  assert.equal(job.error, "ALM can't read notes.mp4. Export it again and add the new file.");
});

it("voices a line, times it at once, and never puts back an old line", async (test) => {
  const line = "That is a phone with extra steps.";
  const one = await beat(line);
  await run("voice", { beatId: one.id, text: line, voice: heart });
  const started = performance.now();
  const second = await beat("Hang on. Did you press it with your nose?");
  const job = await run("voice", { beatId: second.id, text: second.data.line, voice: heart });
  test.diagnostic(`a warm voice reached the beat in ${Math.round(performance.now() - started)} ms`);
  assert.equal(job.status, "succeeded", job.error);
  const voiced = await library.find("beat", second.id, projectId);
  assert.equal(voiced?.data.voiceAssetId, job.result?.assetId);
  const sound = await library.find("asset", String(job.result?.assetId), null);
  assert((sound?.data.durationMs ?? 0) > 1000);
  assert.equal(sound?.data.origin, "scratch");

  // The line changes while the old one is being spoken.
  const slow = `${"This line goes on for a good while, so there is time to change it. ".repeat(6)}`.trim();
  const third = await beat(slow);
  const speaking = run("voice", { beatId: third.id, text: slow, voice: heart });
  await new Promise((resolve) => setTimeout(resolve, 300));
  await patch(third, { line: "Shorter." });
  assert.equal((await speaking).result?.skipped, "The line changed first.");
  const after_ = await library.find("beat", third.id, projectId);
  assert.equal(after_?.data.line, "Shorter.");
  assert.equal(after_?.data.voiceAssetId, undefined);
});

it("never speaks a title, a paid voice or an unknown one", async () => {
  const title = await beat("It's 10 PM", "On screen");
  assert.deepEqual((await run("voice", { beatId: title.id, text: title.data.line, voice: heart })).result, { skipped: "Titles are read, not spoken." });
  const paid = { beatId: title.id, text: title.data.line, voice: { ...heart, engine: "elevenlabs" } };
  await assert.rejects(run("voice", paid), Refused);
  await assert.rejects(runHere(paid, projectId), /Only scratch voices are free/);
  const unknown = await run("voice", { beatId: title.id, text: title.data.line, voice: { ...heart, voiceId: "nobody" } });
  assert.match(unknown.error ?? "", /no scratch voice called nobody/);
});

it("says a few words without a line, so a voice can be heard before it is picked", async () => {
  const text = "Tonight, the noodles fight back.";
  const heard = await run("voice", { text, voice: heart }, { project: null });
  const asset = await library.find("asset", String(heard.result?.assetId), null);
  assert(asset);
  const { provenance, ...rest } = heard.result as { assetId: string; provenance: Provenance };
  assert.deepEqual(rest, { assetId: asset.id });
  assert.deepEqual([provenance.rights, provenance.durationMs], ["cleared", asset.data.durationMs]);
  assert.equal(asset.projectId, null);
  const { origin, rights, workspace, durationMs } = asset.data;
  assert.deepEqual({ origin, rights, workspace }, { origin: "scratch", rights: "cleared", workspace: "studio" });
  assert((durationMs ?? 0) > 500);
  const nothing = await run("voice", { text: "(whispers)", voice: heart });
  assert.match(nothing.error ?? "", /nothing to say/);
});

it("gives the film a line's voice by its words, so a render hears what the director hears", async () => {
  const text = "The noodles have a plan.";
  const { data } = await beat(text, "Narrator");
  const heard = await run("voice", { text, voice: heart });
  const { sounds } = buildFilm(await library.project(projectId), { projectId });
  assert(sounds.some(({ assetId }) => assetId === heard.result?.assetId));
  assert.equal(data.voiceAssetId, undefined);
});

/** Speaks something long, so jobs asked for next have to wait their turn. */
async function keepBusy(): Promise<void> {
  const { id, data } = await beat("This keeps the voice busy while the others line up. ".repeat(2).trim());
  await (await ask("voice", { beatId: id, text: data.line, voice: heart })).started();
}

it("keeps the voice that was asked for last, even when the ids share a millisecond", async () => {
  const { id, data } = await beat("Which one did I ask for last?");
  const input = { beatId: id, text: data.line };
  await keepBusy();
  // Random parts that sort the other way round, so the one asked for first also runs last.
  const moment = newId().slice(0, 14);
  const older = await ask("voice", { ...input, voice: heart }, { id: `${moment}7fff-bfff-ffffffffffff` });
  const newer = await ask("voice", { ...input, voice: { ...heart, voiceId: "am_onyx" } }, { id: `${moment}7000-8000-000000000001` });
  const wanted = (await newer.ended()).result?.assetId;
  assert.equal((await older.ended()).result?.skipped, "A newer voice is already there.");
  assert(wanted);
  assert.equal((await library.find("beat", id, projectId))?.data.voiceAssetId, wanted);
});

it("respects a voice that the director put back after asking for another", async () => {
  const { id, data } = await beat("I liked the first one.");
  const input = { beatId: id, text: data.line };
  const first = String((await run("voice", { ...input, voice: heart })).result?.assetId);
  const set = async (voiceAssetId: string | null): Promise<void> => {
    const now = await library.find("beat", id, projectId);
    assert(now);
    await patch(now, { voiceAssetId });
  };
  // Clearing a voice asks for a new one. Setting one is a choice.
  await set(null);
  await keepBusy();
  const late = await ask("voice", { ...input, voice: { ...heart, voiceId: "bm_lewis" } });
  await set(first);
  assert.equal((await late.ended()).result?.skipped, "A newer voice is already there.");
  assert.equal((await library.find("beat", id, projectId))?.data.voiceAssetId, first);
});

it("gives no voice to a line that became a title while it was spoken", async () => {
  const slow = `${"Words that take a while to say, so that there is time. ".repeat(6)}`.trim();
  const one = await beat(slow);
  const speaking = run("voice", { beatId: one.id, text: slow, voice: heart });
  await new Promise((resolve) => setTimeout(resolve, 300));
  await patch(one, { speaker: "On screen" });
  assert.equal((await speaking).result?.skipped, "Titles are read, not spoken.");
  assert.equal((await library.find("beat", one.id, projectId))?.data.voiceAssetId, undefined);
});

it("refuses a job that doesn't say whose line it is", async () => {
  const other = newId();
  await create("project", { type: "presentation", title: "Another", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false }, other);
  const scene = await create("scene", { order: "a0", title: "One", status: "open", action: "", sound: "" }, newId(), other);
  const line = "Only our own people hear this.";
  const data = { sceneId: scene.id, order: "a0", line, action: "", advance: { type: "auto" as const }, gapFrames: 0, alternates: [] };
  const mine = await create("beat", data, newId(), other);
  const input = { beatId: mine.id, text: line, voice: heart };
  assert.ok((await run("voice", input, { project: other })).result?.assetId);
  for (const project of [null, projectId]) {
    await assert.rejects(run("voice", input, { project }), Refused);
    await assert.rejects(runHere(input, project), /isn't in this project/);
  }
});

it("makes a PowerPoint file and a PDF of a talk, and nothing of a cut", async () => {
  const talk = newId();
  await create("project", { type: "presentation", title: "Slow: a talk", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false }, talk);
  const scene = await create("scene", { order: "a0", title: "Patience", status: "open", action: "", sound: "" }, newId(), talk);
  await create("beat", { sceneId: scene.id, order: "a0", line: "Good morning.", action: "Wait", advance: { type: "cue" }, gapFrames: 0, alternates: [] }, newId(), talk);
  for (const [preset, mime] of [["pptx", "application/vnd.openxmlformats-officedocument.presentationml.presentation"], ["pdf", "application/pdf"]] as const) {
    const job = await run("render", { preset }, { project: talk });
    assert.equal(job.status, "succeeded", job.error);
    const file = await library.find("asset", String(job.result?.assetId), null);
    assert.deepEqual([file?.data.name, file?.data.mime, file?.data.media, file?.data.origin], [`Slow: a talk.${preset}`, mime, "document", "render"]);
  }
  const refused = await run("render", { preset: "pptx", cutId: newId() }, { project: talk });
  assert.match(refused.error ?? "", /not from a cut/);
});

/** What a microphone would give the page: one channel, 16 bits, 16,000 samples a second. */
async function spoken(text: string): Promise<Buffer> {
  const speaker = new Speaker();
  try {
    const { samples, rate } = await speaker.speak({ text, voice: "am_michael", speed: 1 });
    const sound = Buffer.alloc(Math.floor((samples.length * 16_000) / rate) * 2);
    for (let index = 0; index < sound.length / 2; index++) sound.writeInt16LE(Math.round((samples[Math.floor((index * rate) / 16_000)] ?? 0) * 32_767), index * 2);
    return sound;
  } finally {
    await speaker.close();
  }
}

it("writes down what he says while he goes on talking, with his products spelled right", async (test) => {
  await create("brand", { name: "Whistle-Stop", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [] }, newId(), null);
  const memoId = newId();
  // Nobody but the director may do this, so these go without an agent's name.
  const asOwner = (path: string, init: RequestInit) => fetch(`${api}${path}`, { ...init, headers: { "x-alm": "1", ...init.headers } });
  const say = async (offset: number, sound: Buffer) =>
    assert.equal((await asOwner(`/api/memos/${memoId}`, { method: "PATCH", headers: { "upload-offset": String(offset) }, body: new Uint8Array(sound) })).status, 200);
  const words = async (from: number, to: number): Promise<unknown> => {
    const id = newId();
    const job = JSON.stringify({ id, type: "transcribe", projectId: null, input: { memoId, from: from / 2, to: to / 2 } });
    assert.equal((await asOwner("/api/jobs", { method: "POST", headers: { "content-type": "application/json" }, body: job })).status, 200);
    // An agent would find nothing there.
    return until(async () => {
      const { entities } = syncResponse.parse(await (await asOwner("/api/sync?scope=studio&since=1", {})).json());
      const job = parseEntities(entities).find((one) => one.id === id);
      return job?.kind === "job" && job.data.status === "succeeded" && { text: job.data.result?.text };
    }, "his words").then(({ text }) => text);
  };
  const first = await spoken("I have an idea for the whistle stop.");
  const second = Buffer.concat([Buffer.alloc(16_000), await spoken("The dog answers it.")]);
  await say(0, first);
  assert.equal(await words(0, first.length), "I have an idea for the Whistle-Stop.");
  await say(first.length, second);
  const started = performance.now();
  assert.match(String(await words(first.length, first.length + second.length)), /^The dog answers it\.?$/);
  test.diagnostic(`a phrase came back as words in ${Math.round(performance.now() - started)} ms`);
  await say(first.length + second.length, Buffer.alloc(64_000));
  assert.equal(await words(first.length + second.length, first.length + second.length + 64_000), "");
});
