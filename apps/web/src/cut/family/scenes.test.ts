// @vitest-environment node
import { expect, it } from "vitest";
import type { Section } from "../../protocol";
import { type Cut, type Edit, lengthOf } from "../edit/shots";
import { newsFrom } from "./child";
import { blocksOf, bringBack, renew, renewMusic, reorder, without } from "./scenes";
import { withNews } from "./take-news";

/** The same numbers every time, so a film that fails can be found again. */
function dice(seed: number): (sides: number) => number {
  let state = seed;
  return (sides) => {
    state = (state * 48271) % 2147483647;
    return state % sides;
  };
}

/** A film of a few scenes, with music and captions that start and end anywhere. */
function filmFrom(roll: (sides: number) => number): Edit {
  const sections = Array.from({ length: 2 + roll(4) }, (_, scene) =>
    Array.from({ length: 1 + roll(2) }, (__, shot): Section => ({ id: `${scene}-${shot}`, type: "still", assetId: "x", sceneId: `scene-${scene}`, frames: 10 + roll(40) })),
  ).flat();
  const end = lengthOf({ sections });
  const starts = () => [...new Set(Array.from({ length: roll(4) }, () => roll(end)))].sort((a, b) => a - b);
  const clips = starts().map((at, index) => ({ assetId: roll(2) ? "bed" : `music-${index}`, at, in: roll(9), frames: 5 + roll(200), gainDb: 0, fadeIn: 0, fadeOut: 0 }));
  const captions = starts().map((at, index) => ({ id: `caption-${index}`, at, frames: Math.min(1 + roll(30), end - at), text: "Words" }));
  return { sections, captions, mix: { tracks: [{ id: "music", role: "music", name: "Music", clips, gainDb: 0, muted: false, solo: false }], scores: [], duckDb: -12, targetLufs: -14 } };
}

/** What is heard and where. Two pieces that start together have no order. A caption that ran into a last scene stays shorter. */
const heard = ({ sections, mix, captions }: Edit) => ({
  shots: sections.map(({ id }) => id),
  music: mix.tracks.flatMap(({ clips }) => clips.map((clip) => JSON.stringify([clip.at, clip.assetId, clip.in, clip.frames, clip.sceneId]))).sort(),
  captions: captions?.map(({ id, at }) => [id, at]),
});

it("takes scenes out of any film and brings them back, with their own music and no other", () => {
  for (let seed = 1; seed <= 1000; seed++) {
    const roll = dice(seed);
    const film = filmFrom(roll);
    const ids = blocksOf(film).map(({ id }) => id);
    const [one = "", other = ""] = [ids[roll(ids.length)], ids[roll(ids.length)]];
    const shorter = without(film, one);
    expect(renew(film, film, one), `seed ${seed}`).toEqual(film);
    expect(reorder(film, film), `seed ${seed}`).toEqual(film);
    expect(heard(bringBack(shorter, film, one)), `seed ${seed}`).toEqual(heard(film));
    expect(heard(renewMusic(shorter, film, one)), `seed ${seed}`).toEqual(heard(shorter));
    if (one === other) continue;
    expect(heard(renew(shorter, film, other)), `seed ${seed}`).toEqual(heard(shorter));
    if (ids.length > 2) expect(heard(bringBack(without(shorter, other), film, other)), `seed ${seed}`).toEqual(heard(shorter));
  }
});

it("has nothing new left after it took what was new", () => {
  const cut = (edit: Edit, over = {}) => ({ data: { ...edit, captions: [], ...over } }) as unknown as Cut;
  for (let seed = 1; seed <= 1000; seed++) {
    const roll = dice(seed);
    const [before, now] = [filmFrom(roll), filmFrom(roll)];
    const child = cut(without(before, `scene-${roll(2)}`), { versionOf: "film", targetFrames: 240 });
    const news = newsFrom(cut(before).data, cut(now), child);
    // Nothing of this version is left in the film.
    if (!news || news.removed.length === blocksOf(child.data).length) continue;
    expect(newsFrom(cut(before).data, cut(now), cut(withNews(child.data, news, false), { versionOf: "film", targetFrames: 240 })), `seed ${seed}`).toBeNull();
  }
});
