import type { DataOf, EntityOf } from "../protocol";
import { same, type Store, useSelect } from "../store";
import { beatsOf, bookendOf, firstLine, scenesOf, timesOf } from "../story/read";

export type SceneFacts = { id: string; title: string; line: string; picture: string | null; frames: number };

/** The address of a stored picture. */
export function pictureOf(store: Store, assetId: string | undefined): string | null {
  const asset = store.get("asset", assetId);
  if (!asset) return null;
  const { derived, media, sha256 } = asset.data;
  if (derived.poster) return `/media/${derived.poster}`;
  return media === "image" ? `/media/${sha256}` : null;
}

/** A scene's picture, wherever one is shown: the take that plays in it, or else its still, or the first one on a line. */
export function scenePicture(store: Store, sceneId: string | undefined): string | null {
  const scene = store.get("scene", sceneId);
  if (!scene) return null;
  const bookend = bookendOf(store, scene);
  if (bookend) return bookend.type === "card" ? null : pictureOf(store, bookend.assetId);
  const { previs } = scene.data;
  const opensOn = timesOf(store, scene.projectId ?? "").opensOn.get(scene.id);
  // Footage that he picked goes before it, as it does in the film.
  const in3d = previs?.mode === "previs-3d" && !opensOn ? pictureOf(store, previs.assetId) : null;
  if (in3d) return in3d;
  const onLine = beatsOf(store, scene).find(({ data }) => data.frameAssetId)?.data.frameAssetId;
  // A take that landed a moment ago has no picture of its own yet.
  const take = store.get("take", opensOn);
  return pictureOf(store, take?.data.assetId) ?? pictureOf(store, scene.data.frameAssetId) ?? pictureOf(store, onLine);
}

function factsOf(store: Store, project: EntityOf<"project">): SceneFacts[] {
  const { scenes: spans } = timesOf(store, project.id);
  return scenesOf(store, project.id).map((scene) => ({
    id: scene.id,
    title: scene.data.title,
    line: firstLine(store, scene),
    picture: scenePicture(store, scene.id),
    frames: spans.get(scene.id)?.frames ?? 0,
  }));
}

/** What a cover needs to know about a film. The same array comes back until something in it changes. */
export function useSceneFacts(projectId: string): SceneFacts[] {
  return useSelect((store) => {
    const project = store.get("project", projectId);
    return project ? factsOf(store, project) : [];
  }, same);
}

/** The shape of a film's picture, as width over height. */
export function ratioOf({ aspect }: Pick<DataOf<"project">, "aspect">): number {
  const [width = 16, height = 9] = aspect.split(":").map(Number);
  return width / height;
}

/** In the words of the rooms. What is stored has the names they had before. */
export const STAGES: Record<DataOf<"project">["stage"], string> = {
  idea: "Idea",
  writing: "Writing",
  board: "Rough Cut",
  production: "Produce",
  cut: "Edit",
  review: "Review",
  done: "Done",
};
