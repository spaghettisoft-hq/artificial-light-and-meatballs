import { cardOf, isSameShape } from "../../film";
import { kitOf } from "../../kit/kit-of";
import { type DataOf, newId, type Section } from "../../protocol";
import type { Store } from "../../store";
import { nextNumber } from "../first-cut";
import type { Cut, Edit } from "../edit/shots";
import { familyOf, isShort, sizeOf, sourceFor, type Variant, versionName } from "./names";
import { propose } from "./proposal";
import { blocksOf, filling, musicOf, only, remembering, sceneOf } from "./scenes";

/** Starts another length or another shape of a film. It remembers which edit of the film it has. */
export function makeVersion(store: Store, cut: Cut, variant: Variant, cuts: readonly Cut[]): string | null {
  const source = sourceFor(cut, variant, cuts);
  const { projectId } = cut;
  const [film] = familyOf(cut, cuts);
  if (!source || !film || !projectId) return null;
  const { renderAssetId: _made, soundCheck: _heard, sections, mix, signs, captions, ...kept } = source.data;
  const { fps } = kept.format;
  const targetFrames = "seconds" in variant ? variant.seconds * fps : kept.targetFrames;
  const whole: Edit = { sections, mix, ...(signs && { signs }), ...(captions && { captions }) };
  const edit = "seconds" in variant ? only(whole, propose(blocksOf(whole), variant.seconds * fps)) : filling(whole);
  const format = "shape" in variant ? { ...sizeOf(variant.shape, kept.format), fps } : kept.format;
  const version: DataOf<"cut"> = {
    ...kept, ...edit, sections: shaped(store, projectId, edit.sections, format), format, number: nextNumber(store, projectId), name: versionName(isShort(source) ? source : film, { format, targetFrames }), status: "draft",
    parentId: source.id,
    versionOf: source.data.versionOf ?? source.id,
    ...(targetFrames && { targetFrames }),
    // One made from another version has seen of the film what that one has.
    basis: { ...kept.basis, ...(!source.data.versionOf && { [source.id]: store.revisionOf(source) }) },
  };
  const id = newId();
  store.change(`Make ${version.name}`, (tx) => tx.create("cut", { id, projectId, data: version }));
  return id;
}

/** The brand's own film for the start or the end was made for one shape. In another, a card with its mark takes its place. */
export function shaped(store: Store, projectId: string | null, sections: readonly Section[], format: { width: number; height: number }): Section[] {
  const kit = kitOf(store, store.get("project", projectId)?.data);
  const own = [kit.intro, kit.outro, ...(kit.brand?.data.endCards ?? [])].flatMap((card) => (card && "assetId" in card ? [card.assetId] : []));
  const assetOf = (id: string) => store.get("asset", id)?.data;
  return sections.map((section): Section => {
    if (section.type !== "clip" || !own.includes(section.assetId) || isSameShape(format, assetOf(section.assetId) ?? {})) return section;
    const { text, logo } = cardOf(kit, undefined, assetOf);
    const { id, frames, sceneId } = section;
    return { id, frames, ...(sceneId && { sceneId }), type: "card", template: "end", text, ...(logo && { logoAssetId: logo }) };
  });
}

/** What is new in the film. What the two have in common is left alone. `before` is the film as this version knows it, and `music` has the scenes that are out here, and whose music plays on. */
export type News = { before: Edit; newest: Cut; changed: string[]; added: string[]; removed: string[]; music: string[]; isReordered: boolean; hasNewMix: boolean };

/**
 * Everything in a scene that can be seen or heard. The names of its parts and how it is framed are each
 * version's own, and a track with nothing on it is only a fader.
 */
const contentsOf = (edit: Edit, id: string): string => {
  const { sections, mix, signs, captions } = sceneOf(edit, id);
  return JSON.stringify([sections, mix.tracks.flatMap(({ id: trackId, clips }) => (clips.length > 0 ? [[trackId, clips]] : [])), mix.stops ?? [], signs ?? [], captions ?? []], (key, value: unknown) => (key === "id" || key === "focus" || key === "fit" ? undefined : value));
};

const levelsOf = ({ mix: { tracks, scores, activeScoreId, duckDb, targetLufs } }: Edit): string =>
  JSON.stringify([tracks.map(({ id, gainDb, muted }) => [id, gainDb, muted]), scores.map(({ assetId }) => assetId), scores.find(({ id }) => id === activeScoreId)?.assetId, duckDb, targetLufs]);

/** What changed in the film since this version last looked, and isn't in it already. Null when nothing of it matters here. */
export function newsFrom(before: Edit, newest: Cut, child: Cut): News | null {
  // A Short has a few frames of the film, often from the middle of a scene. Taking a whole scene would make another Short of it.
  if (isShort(child)) return null;
  const { data: now } = newest;
  const own = remembering(child.data, before);
  const here = new Set(blocksOf(child.data).map(({ id }) => id));
  const old = new Set(blocksOf(before).map(({ id }) => id));
  const blocks = blocksOf(now).map(({ id }) => id);
  const isNew = (id: string) => contentsOf(now, id) !== contentsOf(before, id) && contentsOf(now, id) !== contentsOf(own, id);
  const changed = blocks.filter((id) => here.has(id) && old.has(id) && isNew(id));
  // A shorter film chose its scenes, so a new one in the parent is no news to it.
  const added = child.data.targetFrames ? [] : blocks.filter((id) => !old.has(id) && !here.has(id));
  const removed = [...old].filter((id) => here.has(id) && !blocks.includes(id));
  // Without its scene, the music of the film still plays here.
  const out = new Set([...old, ...before.mix.tracks.flatMap(({ clips }) => clips.flatMap(({ sceneId }) => sceneId ?? []))]);
  const isNewMusic = (id: string) => musicOf(now, id) !== musicOf(before, id) && musicOf(now, id) !== musicOf(own, id);
  const music = [...out].filter((id) => !here.has(id) && !added.includes(id) && isNewMusic(id));
  const orderOf = (edit: Edit) => blocksOf(edit).flatMap(({ id }) => (here.has(id) && old.has(id) && blocks.includes(id) ? [id] : [])).join();
  const isReordered = orderOf(before) !== orderOf(now) && orderOf(now) !== orderOf(child.data);
  const hasNewMix = levelsOf(before) !== levelsOf(now) && levelsOf(now) !== levelsOf(child.data);
  return changed.length + added.length + removed.length + music.length > 0 || isReordered || hasNewMix ? { before, newest, changed, added, removed, music, isReordered, hasNewMix } : null;
}
