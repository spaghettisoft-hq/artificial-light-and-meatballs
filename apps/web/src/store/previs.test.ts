// A scene in 3D, which he turns while its clip is on the way.
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { DataOf, PrevisSpec, ScenePrevis } from "../protocol";
import { openFilm, PROJECT, settled } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { mergeScene } from "./merge/scene";
import type { Store } from "./store";

const spec = (lens: number): PrevisSpec => ({ version: 1, shot: { width: 640, height: 360, fps: 24, frames: 48, framing: { lens } }, assets: [] });
const shot = (lens: number, more: Partial<ScenePrevis> = {}): ScenePrevis => ({ mode: "previs-3d", spec: spec(lens), ...more });
const clip = { assetId: "clip", diagnostics: [], mark: "24" };

let studio: FakeStudio;
let store: Store;
beforeEach(async () => {
  ({ studio, store } = await openFilm([{ id: "s1", title: "The sofa" }]));
  store.projectOnScreen = PROJECT;
});
afterEach(() => store.close());

const previs = (): ScenePrevis | undefined => store.get("scene", "s1")?.data.previs;
const there = (): ScenePrevis | undefined => (studio.entities.get("s1")?.data as DataOf<"scene">).previs;
const turn = (next: ScenePrevis | null, label = "Turn the shot") => store.change(label, (tx) => tx.patch("scene", "s1", { previs: next }));
/** The worker puts what it made on the scene, as it is in the studio. */
const land = async (made: Partial<ScenePrevis> = clip): Promise<void> => {
  const before = there();
  await studio.write({ label: "Filmed a scene in 3D", ops: [{ op: "patch", id: "s1", baseRev: 99, patch: { previs: { ...before, ...made } } }] });
};
const shows = (wanted: ScenePrevis | undefined) => vi.waitFor(() => expect([previs(), there(), store.waitingCount, store.lostEdits()]).toEqual([wanted, wanted, 0, []]), { interval: 5 });

it("keeps the clip and what he turned, when they meet", async () => {
  turn(shot(24));
  await settled(store);
  studio.isDown = true;
  turn(shot(50));
  await land();
  expect(previs()).toEqual(shot(50));
  studio.isDown = false;
  await shows(shot(50, clip));
});

it("undoes what he did in one step, whatever was filmed since", async () => {
  turn(shot(24), "Show it in 3D");
  await settled(store);
  turn(shot(50), "Change the lens");
  await settled(store);
  await land();
  await vi.waitFor(() => expect(previs()?.assetId).toBe("clip"));
  expect(store.undo()?.label).toBe("Change the lens");
  await settled(store);
  await shows(shot(24, clip));
  expect(store.undo()?.label).toBe("Show it in 3D");
  await settled(store);
  await shows(undefined);
  expect(store.redo()?.label).toBe("Show it in 3D");
  await settled(store);
  await vi.waitFor(() => expect(there()).toMatchObject(shot(24)));
});

it("says so when another device turned the same shot, and mine is on top", () => {
  const all = (was?: ScenePrevis, mine?: ScenePrevis, theirs?: ScenePrevis) => {
    const { merged, ties } = mergeScene({ previs: was }, { previs: mine }, { previs: theirs });
    return [merged.previs, ties.length];
  };
  expect(all(shot(24), shot(50), shot(85))).toEqual([shot(50), 1]);
  expect(all(shot(24), shot(50), shot(24, clip))).toEqual([shot(50, clip), 0]);
  expect(all(shot(24), { ...shot(24), mode: "keyframe" }, shot(35))).toEqual([{ ...shot(35), mode: "keyframe" }, 1]);
  // It goes with its clip, and what he turned meanwhile doesn't go with it.
  expect(all(shot(24), undefined, shot(24, clip))).toEqual([undefined, 0]);
  expect(all(shot(24), shot(24, clip), undefined)).toEqual([undefined, 0]);
  expect(all(shot(24), shot(50), undefined)).toEqual([shot(50), 1]);
  expect(all(undefined, shot(24), shot(24, clip))).toEqual([shot(24, clip), 0]);
  // Everything that was made was made from one shot.
  expect(all(shot(24, { ...clip, clayAssetId: "old" }), shot(50, { ...clip, clayAssetId: "old" }), shot(24, { assetId: "new" }))).toEqual([shot(50, { assetId: "new" }), 0]);
});
