import { estimateFrames, isOnScreen } from "../film/timing";
import { drawingOf, ownDrawingOf, peopleNamed } from "../production/drawing";
import { canRedraw } from "../production/stills";
import { type DataOf, newId, ranksBetween } from "../protocol";
import { canonicalId, PROVIDERS, vendorName } from "../protocol/providers";
import type { Store } from "../store";
import { newBeat } from "../story/beats";
import { rankAt } from "../story/order";
import { type Beat, beatsOf, isLocked, type Scene, scenesOf, shotsOf } from "../story/read";
import { newScene } from "../story/scenes";
import { said } from "./apply";

export type Way = NonNullable<DataOf<"scene">["ways"]>[number];
type BeatData = DataOf<"beat">;

/** "Gemini’s way". */
export const whose = (by: string): string => (by === "owner" ? "What you wrote" : `${PROVIDERS.has(canonicalId(by)) ? vendorName(by) : "The editor"}’s way`);

/** The other ways this scene could go, the next one first. */
export const otherWays = ({ data: { way, ways = [] } }: Scene): Way[] => (way ? ways.filter(({ place }) => place === "instead") : []);

/** Scenes that could come after this one, and aren't in the film. */
export function scenesAfter(store: Store, { projectId, data: { way, ways = [] } }: Scene): Way[] {
  const after = way ? ways.filter(({ place }) => place === "after") : [];
  if (after.length === 0) return after;
  const known = new Set(store.list("beat", projectId).map(({ data }) => data.from?.lineId));
  return after.filter(({ lines }) => lines.length > 0 && !lines.some(({ id }) => known.has(id)));
}

/** It has no picture of its own yet, and can have one: it shows another way, or it was just added. */
export const wantsPicture = (store: Store, scene: Scene): boolean =>
  !isLocked(scene) && !ownDrawingOf(store, scene) && (drawingOf(store, scene) !== undefined || beatsOf(store, scene).some(({ data }) => data.from)) && canRedraw(store, scene);

const plain = (text = "") => text.trim().toLowerCase();
type Cast = Pick<DataOf<"shot">, "characterIds" | "leftOutIds">;
/**
 * A way says nothing about the timing and the voice of its lines, which shot each is in, and who he put in the picture
 * by hand. While the app is open all of that comes back with it.
 */
type Details = { lines: Map<string, { data: BeatData; shotId: string | undefined }>; casts: Map<string, ReadonlyMap<string, Cast>> };
const details = new WeakMap<Store, Details>();

/**
 * Puts another way up, in one step. The one that was up takes its place among the others, as it is now, with its
 * picture. Says how everything was that is different, for the marks on the card. Nothing without that way.
 */
export function takeWay(store: Store, scene: Scene, id: string): Record<string, string> | undefined {
  const { projectId, data: { ways = [], way: up } } = scene;
  const next = otherWays(scene).find((one) => one.id === id);
  if (!projectId || !up || !next) return undefined;
  const beats = beatsOf(store, scene);
  const shots = shotsOf(store, scene);
  const own = ownDrawingOf(store, scene);
  const known = details.get(store) ?? { lines: new Map(), casts: new Map() };
  details.set(store, known);
  known.casts.set(up.id, new Map(shots.map(({ id: shotId, data: { characterIds, leftOutIds } }) => [shotId, { characterIds, ...(leftOutIds && { leftOutIds }) }])));
  const shotOf = (beatId: string | undefined) => shots.find(({ data }) => beatId && data.beatIds.includes(beatId))?.id;
  const used = new Set<string>();
  const lines = beats.map(({ id: beatId, data }) => {
    const { from, speaker, line, action } = data;
    const lineId = from?.pitchId === up.pitchId && !used.has(from.lineId) ? from.lineId : newId();
    used.add(lineId);
    known.lines.set(lineId, { data, shotId: shotOf(beatId) });
    return { id: lineId, text: line, ...(speaker && { speaker }), ...(action && { action }) };
  });
  const camera = shots[0]?.data.camera;
  const last: Way = { id: up.id, by: up.by, what: up.what ?? "", place: "instead", action: scene.data.action, lines, ...(camera && { camera }), ...(own && { takeId: own.take.id }) };
  const was: Record<string, string> = {};
  const isDone = store.change(`Put up ${next.by === "owner" ? "what you wrote" : whose(next.by)}`, (tx) => {
    // He goes on from last to first, so the one that was up is the last he comes back to.
    tx.patch("scene", scene.id, { action: next.action, ways: [...ways.filter((one) => one !== next), last], way: { id: next.id, by: next.by, pitchId: up.pitchId, ...(next.what && { what: next.what }) }, ...(isLocked(scene) && { status: "revise" }) });
    if (next.action !== scene.data.action) was[`${scene.id}:action`] = scene.data.action;
    const left = [...beats];
    const orders = ranksBetween(null, null, next.lines.length);
    /** The shot each line is in. A new one is in that of the line before. */
    let shotId = shots[0]?.id;
    const covers = new Map<string, string[]>(shots.map((shot) => [shot.id, []]));
    next.lines.forEach((line, index) => {
      const place = { order: orders[index] ?? "", from: { pitchId: up.pitchId, lineId: line.id } };
      const action = line.action ?? "";
      const same = takeSame(left, line);
      const before = known.lines.get(line.id);
      let beatId = same?.id;
      if (same) {
        tx.patch("beat", same.id, { ...place, action });
        if (same.data.action !== action) was[`${same.id}:action`] = same.data.action;
      } else {
        beatId = tx.create("beat", { projectId, data: newBeat(store, projectId, { sceneId: scene.id, order: place.order }, { ...(before?.data.line === line.text && before.data), ...place, sceneId: scene.id, ...said(store, projectId, line.speaker ?? ""), line: line.text, action }) });
        was[`${beatId}:${line.text ? "line" : "action"}`] = "";
      }
      shotId = shots.find((shot) => shot.id === before?.shotId)?.id ?? shotOf(same?.id) ?? shotId;
      if (shotId && beatId) covers.get(shotId)?.push(beatId);
    });
    for (const beat of left) tx.delete(beat.id);
    // Whoever speaks is in the picture anyway. Others are when its own words name them, and nobody stays from the way before.
    const named = peopleNamed(store, projectId, [next.action, ...next.lines.map(({ action = "" }) => action)].join(" ")).map((one) => one.id);
    shots.forEach((shot, index) => {
      const { characterIds, leftOutIds = null } = known.casts.get(next.id)?.get(shot.id) ?? { characterIds: index === 0 ? named : [] };
      tx.patch("shot", shot.id, { beatIds: covers.get(shot.id) ?? [], characterIds, leftOutIds });
    });
    if (shots[0] && next.camera && next.camera !== camera) tx.patch("shot", shots[0].id, { camera: next.camera });
    // Its own picture comes back. Without one, the picture stays until there is one.
    const take = store.get("take", next.takeId);
    if (take && ["ready", "picked"].includes(take.data.status)) tx.patch("shot", take.data.shotId, { pickedTakeId: take.id });
  });
  return isDone ? was : undefined;
}

/** The line that says the same already. It stays, with its voice. */
function takeSame(left: Beat[], { speaker, text, action }: Way["lines"][number]): Beat | undefined {
  const at = left.findIndex(({ data }) => plain(data.speaker) === plain(speaker) && data.line.trim() === text.trim() && (text.trim() !== "" || data.action.trim() === action?.trim()));
  return at < 0 ? undefined : left.splice(at, 1)[0];
}

/** Puts one more scene in the film, right behind this one. Says which. */
export function addSceneAfter(store: Store, scene: Scene, { what, action, camera, lines }: Way): string | undefined {
  const { projectId, data: { way, setId, outfits } } = scene;
  if (!projectId || !way) return undefined;
  const scenes = scenesOf(store, projectId);
  const order = rankAt(scenes.map(({ data }) => data.order), scenes.findIndex(({ id }) => id === scene.id) + 1);
  const { fps = 24 } = store.get("project", projectId)?.data ?? {};
  let id: string | undefined;
  store.change("Add a scene", (tx) => {
    const sceneId = tx.create("scene", { projectId, data: newScene(order, { title: what, action, ...(setId && { setId }), ...(outfits && { outfits }) }) });
    const orders = ranksBetween(null, null, lines.length);
    const beatIds = lines.map((line, index) => tx.create("beat", { projectId, data: newBeat(store, projectId, { sceneId, order: orders[index] ?? "" }, { ...said(store, projectId, line.speaker ?? ""), line: line.text, action: line.action ?? "", from: { pitchId: way.pitchId, lineId: line.id } }) }));
    const frames = Math.max(fps, lines.reduce((sum, { text, action: act = "" }) => sum + estimateFrames(text || act, fps), 0));
    // Words on screen without a camera are a card. Whoever speaks over it is in no picture, and only a shot can say that.
    const voices = lines.filter((line) => line.text.trim() && !isOnScreen(line));
    const isCard = !camera && voices.length > 0 && lines.some((line) => line.text.trim() && isOnScreen(line));
    const heard = isCard ? [...new Set(voices.flatMap(({ speaker = "" }) => said(store, projectId, speaker).characterId ?? []))] : [];
    if (camera || isCard) tx.create("shot", { projectId, data: { sceneId, order: "a0", beatIds, title: "", camera: camera ?? "", prompt: "", characterIds: [], ...(heard.length > 0 && { leftOutIds: heard }), params: {}, frames, ...(setId && { setId }) } });
    id = sceneId;
  });
  return id;
}
