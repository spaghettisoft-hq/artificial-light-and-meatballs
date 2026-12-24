import { describe, expect, it } from "vitest";
import type { Entity } from "../protocol";
import { freeze } from "../cut/edit/freeze";
import { hasPictureInIt } from "../production/drawing";
import { emptyScenes, shotsInOrder } from "../production/read";
import type { Store } from "../store";
import { bookendOf, cardWords, type Scene } from "../story/read";
import { buildFilm, changedScenes, filmFromCut } from ".";

const at = { rev: 1, deleted: false, updatedAt: "2026-12-23T00:00:00Z", updatedBy: { type: "agent", name: "Crew" } };
const made = (kind: string, id: string, data: object, more: object = {}): Entity => ({ id, kind, projectId: "p", ...at, data, ...more }) as unknown as Entity;
const file = (id: string, name: string, media: string, more: object = {}) =>
  made("asset", id, { sha256: `${id}00000000000000`, name, mime: media === "document" ? "font/ttf" : `${media}/x`, bytes: 1000, media, rights: "cleared", origin: "import", silentOnly: false, workspace: "studio", tags: [], derived: {}, ...more });

const kit = {
  name: "Whistle-Stop", version: 1, logoAssetIds: ["pdf", "logo"], fonts: ["Anton", "IBM Plex Mono", "Young Serif", "Hanken Grotesk"],
  colors: [{ name: "Orange", hex: "#F95402" }, { name: "Deep teal", hex: "#0F2325" }, { name: "Campaign ink", hex: "#241F1D" }, { name: "Campaign paper", hex: "#FFF2DF" }, { name: "Campaign signal", hex: "#B73F16" }],
  voice: "", claims: [], bannedWords: [], endCards: [{ assetId: "end" }, { text: "Send a video to a friend. whistle-stop.example" }], sonicAssetIds: ["over"],
};
const files = [
  file("anton", "Anton.ttf", "document"), file("anton2", "Anton campaign.woff2", "document", { rights: "unknown" }), file("plex", "IBM Plex Mono Medium.ttf", "document"), file("hanken", "Hanken Grotesk.woff2", "document"),
  file("pdf", "logo.pdf", "document", { mime: "application/pdf" }), file("logo", "logo.svg", "image"),
  file("end", "End card.mp4", "video", { width: 1920, height: 1080, frames: 96, fps: 24 }), file("over", 'App send sound ("over").mp3', "audio", { durationMs: 2000 }),
];
const project = (more: object = {}) => made("project", "p", { type: "commercial", title: "Lost", idea: "He calls.\nwrite to somebody you like\nwhistle stop", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false, brandId: "kit", ...more });
const scene = (id: string, order: string) => made("scene", id, { order, title: id, status: "open", action: "", sound: "" });
const beat = (id: string, sceneId: string, line: string, more: object = {}, by: object = {}) =>
  made("beat", id, { sceneId, order: id, line, action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [], ...more }, by);
const ending = [scene("s1", "a0"), beat("b1", "s1", "Hey."), scene("s2", "a1"), beat("b2", "s2", "Write to somebody you like.", { speaker: "On screen" }), beat("b3", "s2", "See you there.", { speaker: "On screen" }), beat("b4", "s2", "Whistle-Stop", { speaker: "On screen" }), beat("b5", "s2", "", { action: 'SOUND: App send sound ("over").' })];
const film = (more: object = {}, script = ending) => buildFilm([project(more), made("brand", "kit", kit), ...files, ...script]);
const last = (of: ReturnType<typeof film>) => of.segments.filter(({ sceneId }) => sceneId === "s2").map(({ picture }) => picture);

describe("the type of a brand", () => {
  it("is its first face for headlines, its second for small print and its last for what one reads", () => {
    expect(film().look).toEqual({ head: { family: "Anton", assetId: "anton" }, small: { family: "IBM Plex Mono", assetId: "plex" }, read: { family: "Hanken Grotesk", assetId: "hanken" }, ground: "#FFF2DF", ink: "#241F1D", accent: "#B73F16" });
  });

  it("never takes a file of another film", () => {
    const away = [{ ...file("anton", "Anton.ttf", "document"), projectId: "other" }];
    expect(buildFilm([project(), made("brand", "kit", { ...kit, fonts: ["Anton"] }), ...away]).look).not.toHaveProperty("head");
  });

  it("goes without a face that has no file, and without colors that can't be read", () => {
    const poor = { ...kit, fonts: ["Young Serif"], colors: [{ name: "Night", hex: "#0A0A14" }, { name: "Ink", hex: "#101020" }, { name: "Blue", hex: "#1010A0" }] };
    expect(buildFilm([project(), made("brand", "kit", poor), ...files]).look).toEqual({ ground: "#0A0A14", ink: "#F4F2EE", accent: "#F4F2EE" });
  });

  it("is ALM's own without a brand, and in a cut from before", () => {
    expect(film({ brandId: undefined })).not.toHaveProperty("look");
    const cut = { name: "Cut 1", number: 1, status: "approved", sections: [{ id: "a", type: "card", template: "title", text: { title: "Hi" }, frames: 24 }], mix: { tracks: [], scores: [], duckDb: 0, targetLufs: -14 }, format: { width: 1920, height: 1080, fps: 24 }, basis: {} };
    const entities = [project(), made("brand", "kit", kit), ...files];
    expect(filmFromCut(made("cut", "c", cut) as never, entities)).not.toHaveProperty("look");
    const { look } = film();
    expect(filmFromCut(made("cut", "c", { ...cut, look }) as never, entities)).toMatchObject({ look, media: { anton: {} } });
  });
});

describe("the end of a film", () => {
  it("has his own words first, then the brand's film with its sound where the name stands", () => {
    const made = film();
    expect(last(made)).toEqual([{ type: "card", template: "title", text: { title: "Write to somebody you like." } }, { type: "video", assetId: "end", in: 0, fit: "cover" }]);
    const start = made.segments.at(-1)?.at;
    expect(made.sounds).toMatchObject([{ assetId: "over", at: start, frames: 48, trackId: "sounds", speech: false }]);
    expect(made.frames).toBe(made.segments.reduce((sum, { frames }) => sum + frames, 0));
  });

  it("keeps a line he wrote in the script since", () => {
    const his = ending.map((each) => (each.id === "b3" ? { ...each, updatedBy: { type: "owner" as const, name: "Director" } } : each));
    expect(last(film({}, his))).toHaveLength(3);
  });

  it("is a card with the mark and the address on a screen of another shape", () => {
    expect(last(film({ aspect: "9:16" })).at(-1)).toEqual({ type: "card", template: "end", text: { title: "Send a video to a friend.", link: "whistle-stop.example" }, logo: "logo" });
  });

  describe("with a voice over the last card", () => {
    const spoken = (durationMs: number, shot: object = {}): Entity[] => [
      scene("s1", "a0"), beat("b1", "s1", "Hey."), { ...scene("s2", "a1"), data: { order: "a1", title: "Outro", status: "open", action: "White words on black.", sound: "" } } as Entity,
      beat("b2", "s2", "Whistle-Stop", { speaker: "On screen" }), beat("b3", "s2", "Send a card to the aunt you keep meaning to visit.", { speaker: "Sloane", characterId: "sloane", voiceAssetId: "said" }),
      file("said", "said.wav", "audio", { durationMs }),
      made("shot", "x", { sceneId: "s2", order: "a", beatIds: ["b2", "b3"], title: "", camera: "", prompt: "", characterIds: [], leftOutIds: ["sloane"], params: {}, frames: 24, ...shot }),
    ];

    it("ends like the brand, and she is heard over it", () => {
      const own = film({}, spoken(3000));
      expect(last(own)).toEqual([{ type: "video", assetId: "end", in: 0, fit: "cover" }]);
      const at = own.segments.at(-1)?.at;
      expect(own.sounds).toMatchObject([{ assetId: "said", at, frames: 72, speech: true }]);
      expect(own.captions.at(-1)).toMatchObject({ at, speaker: "Sloane" });
      // Its film is 96 frames long.
      expect(own.scenes.at(-1)?.frames).toBe(96);
    });

    it("holds the last frame until she is done", () => {
      const own = film({}, spoken(6000));
      expect(last(own)).toEqual([{ type: "video", assetId: "end", in: 0, fit: "cover" }, { type: "video", assetId: "end", in: 95, fit: "cover", hold: true }]);
      expect(own.frames).toBeGreaterThanOrEqual((own.segments.at(-2)?.at ?? 0) + 144);
    });

    it("is nothing to draw or to shoot, unless the shot shows somebody or has a camera", () => {
      const seen = (shot: object, more: object = {}) => {
        const all = [project(more), made("brand", "kit", kit), ...files, ...spoken(3000, shot)];
        const store = { get: (kind: string, id: string) => all.find((each) => each.kind === kind && each.id === id), list: (kind: string) => all.filter((each) => each.kind === kind) } as unknown as Store;
        return [hasPictureInIt(store, store.get("scene", "s2") as Scene), shotsInOrder(store, "p").length];
      };
      expect(seen({})).toEqual([false, 0]);
      expect(seen({}, { brandId: undefined })).toEqual([false, 0]);
      expect(seen({ characterIds: ["sloane"], leftOutIds: [] })).toEqual([true, 1]);
      expect(seen({ camera: "Close on the phone in her hand" })).toEqual([true, 1]);
    });

    it("keeps the words up where no kit has an ending", () => {
      const drawn = [...spoken(3000), file("strangers", "strangers.png", "image"), made("take", "t", { shotId: "x", number: 1, assetId: "strangers", status: "ready", recipe: { provider: "codex", model: "", prompt: "", params: {}, referenceAssetIds: [] } })];
      expect(last(film({ brandId: undefined }, drawn)).map(({ type }) => type)).toEqual(["card"]);
      expect(last(film({ brandId: undefined }, spoken(3000)))).toEqual([{ type: "card", template: "title", text: { title: "Whistle-Stop" } }]);
    });
  });

  it("never changes in a scene he approved", () => {
    const approved = (more: object = {}) => ending.map((each) => (each.id === "s2" ? { ...each, data: { ...each.data, status: "approved", ...more } } : each)) as Entity[];
    expect(last(film({}, approved())).every(({ type }) => type === "card")).toBe(true);
    expect(last(film({}, approved({ bookend: { assetId: "end" } }))).at(-1)).toMatchObject({ assetId: "end" });
    // The kit has another one by now.
    const later = { ...kit, outro: { text: "Say it later." } };
    const then = buildFilm([project(), made("brand", "kit", later), ...files, ...approved({ bookend: { assetId: "end" } })]);
    expect(last(then).at(-1)).toMatchObject({ assetId: "end" });
  });

  it("stays the script's own when he picked a picture for it or put one there, in a talk, and without a brand", () => {
    const own = ending.map((each) => (each.id === "s2" ? { ...each, data: { ...each.data, frameAssetId: "logo" } } : each)) as Entity[];
    expect(last(film({}, own)).some(({ type }) => type === "video")).toBe(false);
    const shot = made("shot", "x", { sceneId: "s2", order: "a", beatIds: ["b2"], title: "", camera: "Close on the phone", prompt: "", characterIds: [], params: {}, frames: 24 });
    for (const each of [film({}, [...ending, shot]), film({ type: "presentation" }), film({ brandId: undefined })]) expect(last(each).every(({ type }) => type === "card")).toBe(true);
  });
});

describe("a script that ends on a joke", () => {
  const joke = (more: object = {}): Entity[] => [scene("s1", "a0"), beat("b1", "s1", "So how does it work?"), { ...scene("s2", "a1"), data: { order: "a1", title: "The table", status: "open", action: "She stares at him.", sound: "", ...more } } as Entity, beat("b2", "s2", "You talk.", { speaker: "Percy" })];

  it("ends with the brand's outro after it, in no scene of his", () => {
    const own = film({}, joke());
    const [before, outro] = own.scenes.slice(-2);
    expect(own.segments.at(-1)).toMatchObject({ at: (before?.at ?? 0) + (before?.frames ?? 0), frames: 96, picture: { type: "video", assetId: "end" } });
    expect(own.segments.at(-1)).not.toHaveProperty("sceneId");
    expect(outro).toMatchObject({ id: "outro", number: 3, title: "Outro", frames: 96 });
    expect(own.frames).toBe((outro?.at ?? 0) + 96);
    expect(film({ aspect: "9:16" }, joke()).segments.at(-1)?.picture).toMatchObject({ type: "card", template: "end", logo: "logo" });
  });

  it("also when he approved the joke", () => {
    expect(film({}, joke({ status: "approved" })).scenes.at(-1)?.id).toBe("outro");
  });

  it("goes into a new cut as a shot of its own, which he can take out", () => {
    const own = film({}, joke());
    const cut = freeze({ film: own, number: 1, mix: undefined, basis: { s1: 1, s2: 1 } });
    expect(cut.sections.at(-1)).toMatchObject({ type: "clip", assetId: "end", frames: 96 });
    expect(cut.sections.at(-1)).not.toHaveProperty("sceneId");
    const without = { ...cut, sections: cut.sections.slice(0, -1) };
    const entities = [project(), made("brand", "kit", kit), ...files, ...joke()];
    expect(filmFromCut(made("cut", "c", without) as never, entities).frames).toBe(own.frames - 96);
    // Compared with the storyboard it is the same outro, and gone only where he took it out.
    const changes = (data: object) => changedScenes(own, filmFromCut(made("cut", "c", data) as never, entities)).filter(({ sceneId }) => sceneId === "outro").map(({ change }) => change);
    expect([changes(cut), changes(without)]).toEqual([["same"], ["removed"]]);
  });

  it("has no outro where nothing asks for one", () => {
    const none = (of: ReturnType<typeof film>) => expect(of.scenes.map(({ id }) => id)).not.toContain("outro");
    for (const type of ["presentation", "meme", "image"]) none(film({ type }, joke()));
    none(film({ brandId: undefined }, joke()));
    none(film({}, joke({ source: { cutId: "x", start: 0, end: 24 } })));
    none(film({}, []));
    none(film());
    // He approved the card as it was, or put his own picture there.
    for (const his of [{ status: "approved" }, { frameAssetId: "logo" }]) none(film({}, ending.map((each) => (each.id === "s2" ? { ...each, data: { ...each.data, ...his } } : each)) as Entity[]));
    none(buildFilm([project(), made("brand", "kit", kit), ...files, ...joke()], { sceneIds: ["s2"] }));
  });
});

describe("an end card that he added, which has no shot", () => {
  const added = (more: object = {}, by: object = {}): Entity[] => [
    scene("s1", "a0"), beat("b1", "s1", "You talk.", { speaker: "Percy" }),
    { ...scene("s2", "a1"), data: { order: "a1", title: "Sloane\u2019s end card and a final send", status: "open", action: "", sound: "", ...more } } as Entity,
    beat("b2", "s2", "Send a card to the aunt you keep meaning to visit.", { speaker: "Sloane", characterId: "sloane", ...by }),
    beat("b3", "s2", "Whistle-Stop", { speaker: "On screen" }), beat("b4", "s2", "", { action: 'SOUND: App send sound ("over").' }),
  ];
  const storeOf = (all: Entity[]) => ({ get: (kind: string, id: string) => all.find((each) => each.kind === kind && each.id === id), list: (kind: string) => all.filter((each) => each.kind === kind) }) as unknown as Store;

  it("is the brand's outro, with the voice and the sound over it", () => {
    const own = film({}, added());
    expect(last(own).map((picture) => (picture.type === "video" ? picture.assetId : picture.type))).toEqual(["end", "end"]);
    expect(own.scenes.map(({ id }) => id)).toEqual(["s1", "s2"]);
    expect(own.sounds.at(-1)).toMatchObject({ assetId: "over" });
    expect(own.captions.at(-1)?.text).toContain("meaning to visit");
  });

  it("is nothing to draw, and Production misses no shot", () => {
    for (const more of [{}, { brandId: undefined }]) {
      const store = storeOf([project(more), made("brand", "kit", kit), ...files, ...added()]);
      expect([hasPictureInIt(store, store.get("scene", "s2") as Scene), emptyScenes(store, "p").map(({ id }) => id)]).toEqual([false, ["s1"]]);
    }
  });

  it("is no card when nothing says so", () => {
    const store = storeOf([project(), made("brand", "kit", kit), ...files, ...added({ title: "Ten o\u2019clock", action: "Sloane at her desk." })]);
    expect(hasPictureInIt(store, store.get("scene", "s2") as Scene)).toBe(true);
  });
});

it("a sound is never a picture", () => {
  const cue = (id: string, sceneId: string) => beat(id, sceneId, "", { action: "SOUND: a door slams" });
  const script = [scene("s1", "a0"), cue("b1", "s1"), beat("b2", "s1", "Who is there?", { speaker: "Percy" }), cue("b3", "s1"), scene("s2", "a1"), cue("b4", "s2")];
  const own = film({ brandId: undefined }, script);
  expect(JSON.stringify(own.segments)).not.toContain("SOUND");
  expect(own.segments.map(({ sceneId, frames }) => [sceneId, frames])).toEqual(own.scenes.map(({ id, frames }) => [id, frames]));
  expect(own.segments[0]?.picture).toMatchObject({ text: { line: "Who is there?" } });
  expect(JSON.stringify(freeze({ film: own, number: 1, mix: undefined, basis: {} }).sections)).not.toContain("SOUND");
});

it("a cue that names one of the brand's sounds plays it for as long as it is", () => {
  const script = [scene("s1", "a0"), beat("b1", "s1", "", { action: 'SOUND: app send sound (over)' }), beat("b2", "s1", "", { action: "SOUND: a door" }), scene("s2", "a1"), beat("b3", "s2", "Bye.")];
  const made = film({}, script);
  expect(made.sounds).toMatchObject([{ assetId: "over", at: 0, frames: 48 }]);
  expect(made.beats[0]?.frames).toBe(48);
});

it("a brand's sound goes over what the footage has", () => {
  const clip = file("clip", "clip.mp4", "video", { frames: 96, fps: 24, derived: { peaks: "x" } });
  const shot = made("shot", "x", { sceneId: "s1", order: "a", beatIds: ["b1"], title: "", camera: "", prompt: "", characterIds: [], params: {}, frames: 48, pickedTakeId: "t" });
  const take = made("take", "t", { shotId: "x", number: 1, assetId: "clip", status: "picked", recipe: { provider: "x", model: "", prompt: "", params: {}, referenceAssetIds: [] } });
  const script = [scene("s1", "a0"), beat("b1", "s1", "", { action: "SOUND: App send sound (over)" }), scene("s2", "a1"), beat("b2", "s2", "Bye."), clip, shot, take];
  expect(film({}, script).sounds.filter(({ at }) => at === 0).map(({ assetId }) => assetId).toSorted()).toEqual(["clip", "over"]);
});

it("on the wall, the last scene is what plays there, and nobody draws it", () => {
  const seen = (more: object = {}) => {
    const all = [project(more), made("brand", "kit", kit), ...files, ...ending];
    const store = { get: (kind: string, id: string) => all.find((each) => each.kind === kind && each.id === id), list: (kind: string) => all.filter((each) => each.kind === kind) } as unknown as Store;
    const end = store.get("scene", "s2") as Scene;
    return [bookendOf(store, end)?.type, cardWords(store, end), hasPictureInIt(store, end)];
  };
  expect(seen()).toEqual(["card", "Write to somebody you like.", false]);
  expect(seen({ idea: "" })).toEqual(["video", "s2", false]);
  expect(seen({ brandId: undefined })).toEqual([undefined, "Write to somebody you like.", false]);
});
