import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProjectFilm } from "../../player/project/project-film";
import type { Store } from "../../store";
import { openFilm, PROJECT, settled } from "../../test/film";
import type { FakeStudio } from "../../test/studio";
import { cutsOf, makeCut, saveEdit } from "../actions";
import { trimToLength } from "../edit/moves";
import type { Cut } from "../edit/shots";
import { makeVersion } from "./child";
import { settleNews } from "./take-news";

let store: Store;
let studio: FakeStudio;
let film: ProjectFilm;

beforeEach(async () => {
  const beat = { advance: { type: "frames" as const, frames: 48 } };
  ({ store, studio } = await openFilm([
    { id: "s1", title: "Kitchen", beats: [{ id: "b1", line: "It is not ready.", ...beat }] },
    { id: "s2", title: "Table", beats: [{ id: "b2", line: "Now it is.", ...beat }] },
  ]));
  film = new ProjectFilm(store, PROJECT);
});
afterEach(async () => {
  film.dispose();
  await settled(store);
  store.close();
});

const get = (id: string | null) => store.get("cut", id) as Cut;

it("makes another shape without the render and the sound check of the one it came from", async () => {
  const id = makeCut(store, film);
  await settled(store);
  await studio.write({ label: "Rendered", ops: [{ op: "patch", id: id ?? "", baseRev: 1, patch: { renderAssetId: "wide", soundCheck: { at: "2026-12-22T09:00:00Z" }, status: "ready" } }] });
  await settled(store);
  for (let tries = 0; tries < 100 && !get(id).data.renderAssetId; tries++) await new Promise((resolve) => setTimeout(resolve, 5));
  expect(get(id).data.renderAssetId).toBe("wide");
  for (const variant of [{ shape: "9:16" }, { seconds: 1 }] as const) {
    const version = get(makeVersion(store, get(id), variant, cutsOf(store, PROJECT)));
    expect(version.data).not.toHaveProperty("renderAssetId");
    expect(version.data).not.toHaveProperty("soundCheck");
    expect(version.data).toMatchObject({ versionOf: id, status: "draft" });
  }
});

it("remembers the edit it was made from, also when that has not reached the studio yet", async () => {
  const id = makeCut(store, film);
  await settled(store);
  const shorten = (frames: number) => {
    const cut = get(id);
    saveEdit(store, cut, "Trim a shot", trimToLength(cut.data, cut.data.sections[0]?.id ?? "", "tail", frames));
  };
  shorten(40);
  shorten(36);
  const versionId = makeVersion(store, get(id), { shape: "9:16" }, cutsOf(store, PROJECT));
  await settled(store);
  const seen = async (rev = 0) => (await store.api.history(id ?? ""))[get(id).rev - rev]?.after as Cut["data"];
  expect((await seen(get(versionId).data.basis[id ?? ""])).sections[0]?.frames).toBe(36);
  // The same holds when he settles the news.
  shorten(30);
  settleNews(store, get(versionId), { before: get(id).data, newest: get(id), changed: ["s1"], added: [], removed: [], music: [], isReordered: false, hasNewMix: false }, true);
  await settled(store);
  expect((await seen(get(versionId).data.basis[id ?? ""])).sections[0]?.frames).toBe(30);
});

it("fills another shape with an imported film, whose clips are fitted whole", async () => {
  // A film brought in whole: one clip for each shot, and one recording under all of them.
  const sections = Array.from({ length: 46 }, (_, index) => ({ id: `shot-${index}`, type: "clip", assetId: `file-${index}`, in: 0, frames: 72, fit: "contain", muted: true }));
  const stem = { id: "dialogue", role: "dialogue", name: "Dialogue", gainDb: 0, muted: false, solo: false, clips: [{ assetId: "stem", at: 0, in: 0, frames: 3312, gainDb: 0, fadeIn: 0, fadeOut: 0 }] };
  const data = { name: "The Window, from its 46 sections", number: 9, status: "draft", basis: {}, sections, mix: { tracks: [stem], scores: [], duckDb: -12, targetLufs: -14 }, format: { width: 1920, height: 1080, fps: 24 } };
  await studio.write({ label: "Import", ops: [{ op: "create", kind: "cut", id: "window", projectId: PROJECT, data }] });
  for (let tries = 0; tries < 100 && !get("window"); tries++) await new Promise((resolve) => setTimeout(resolve, 5));
  const make = (variant: { shape: "9:16" } | { seconds: number }) => get(makeVersion(store, get("window"), variant, cutsOf(store, PROJECT))).data;
  const fits = (cut: Cut["data"]) => new Set(cut.sections.map((section) => section.type === "clip" && section.fit));
  expect(fits(make({ shape: "9:16" }))).toEqual(new Set(["cover"]));
  expect(fits(make({ seconds: 60 }))).toEqual(new Set(["contain"]));
  expect(get("window").data.sections).toEqual(sections);
});

it("ends on the brand's mark where the shape is not that of its own film", async () => {
  const file = (name: string, media: string, more = {}) => ({ sha256: name, name, mime: `${media}/x`, bytes: 1, media, rights: "cleared", origin: "import", silentOnly: false, workspace: "studio", tags: [], derived: {}, ...more });
  const kit = { name: "Al Dente", version: 1, logoAssetIds: ["logo"], fonts: [], colors: [], voice: "", claims: [], bannedWords: [], endCards: [{ assetId: "end" }], taglines: ["Wait for it."], sonicAssetIds: [] };
  const sections = [{ id: "one", type: "clip", assetId: "shot", in: 0, frames: 48, fit: "cover", muted: true }, { id: "two", type: "clip", assetId: "end", in: 0, frames: 72, fit: "cover", muted: true }];
  const data = { name: "Cut 01", number: 1, status: "draft", basis: {}, sections, mix: { tracks: [], scores: [], duckDb: -12, targetLufs: -14 }, format: { width: 1920, height: 1080, fps: 24 } };
  await studio.write({ label: "Kit", ops: [
    { op: "create", kind: "asset", id: "end", projectId: null, data: file("end.mp4", "video", { width: 1920, height: 1080, frames: 72, fps: 24 }) },
    { op: "create", kind: "asset", id: "logo", projectId: null, data: file("logo.svg", "image") },
    { op: "create", kind: "brand", id: "kit", projectId: null, data: kit },
    { op: "create", kind: "cut", id: "cut", projectId: PROJECT, data },
  ] });
  store.change("Wear it", (tx) => tx.patch("project", PROJECT, { brandId: "kit" }));
  await vi.waitFor(() => expect(get("cut") && store.get("brand", "kit")).toBeDefined());
  const tall = get(makeVersion(store, get("cut"), { shape: "9:16" }, cutsOf(store, PROJECT))).data;
  expect(tall.sections).toEqual([sections[0], { id: "two", frames: 72, type: "card", template: "end", text: { title: "Wait for it." }, logoAssetId: "logo" }]);
  // The wide film changes its ending, and the tall one takes that over.
  await settled(store);
  const tallCut = cutsOf(store, PROJECT).find(({ data: { format } }) => format.height > format.width) as Cut;
  const [one, two] = get("cut").data.sections;
  if (!one || !two) throw new Error("It has two shots.");
  const newest = get(saveEdit(store, get("cut"), "Trim a shot", { ...get("cut").data, sections: [one, { ...two, frames: 60 }] }).cutId);
  const news = { before: get("cut").data, newest, changed: ["two"], added: [], removed: [], music: [], isReordered: false, hasNewMix: false };
  expect(get(settleNews(store, tallCut, news, true)).data.sections.at(-1)).toMatchObject({ type: "card", template: "end", frames: 60 });
  const short = get(makeVersion(store, get("cut"), { seconds: 5 }, cutsOf(store, PROJECT))).data;
  expect(short.sections.at(-1)).toMatchObject({ type: "clip", assetId: "end" });
});
