import type { EntityOf } from "../protocol";
import type { Store } from "../store";
import { isLocked, type Scene } from "./read";

type Cut = EntityOf<"cut">;

/** A cut that shows a scene differently from the cut before it. */
export type Drift = { cut: string; at: string };

/** Whether the latest cut changed an approved scene. It says nothing about which came first. */
export function driftOf(store: Store, scene: Scene): Drift | null {
  if (!isLocked(scene)) return null;
  const cuts = store.list("cut", scene.projectId);
  const latest = cuts.reduce<Cut | null>((best, cut) => (!best || cut.data.number > best.data.number ? cut : best), null);
  const parent = store.get("cut", latest?.data.parentId);
  if (!latest || !parent || sectionsOf(latest, scene.id) === sectionsOf(parent, scene.id)) return null;
  return { cut: latest.data.name, at: latest.updatedAt };
}

/**
 * When a scene was approved. Its last update usually is that moment, but an approved scene can still be
 * moved, so its history has the answer.
 */
export async function approvedAt(store: Store, scene: Scene): Promise<string | null> {
  const past = await store.api.history(scene.id);
  return past.find(({ before, after }) => after?.status === "approved" && before?.status !== "approved")?.at ?? null;
}

/** What a cut shows in a scene, without the IDs that differ between any two cuts. */
function sectionsOf(cut: Cut, sceneId: string): string {
  return JSON.stringify(cut.data.sections.filter((section) => section.sceneId === sceneId).map(({ id: _, ...section }) => section));
}
