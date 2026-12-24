import { type Incoming, losesSound, type Store, useIncoming } from "../store";
import { isLocked, type Scene } from "../story/read";

/** The first picture or clip in a drop or a paste. */
export function pictureIn(data: DataTransfer | null): File | null {
  return [...(data?.files ?? [])].find((file) => /^(image|video)\//.test(file.type)) ?? null;
}

export const hasFiles = (data: DataTransfer | null): boolean => data?.types.includes("Files") ?? false;

/** Shows the picture now and sends it behind. Closing the app halfway loses nothing. */
export function setFrame(store: Store, scene: Scene, file: File): void {
  const { id, projectId } = scene;
  if (isLocked(scene)) store.say("This scene is approved. Set it to Revise to change its picture.");
  else if (projectId) {
    const silentOnly = losesSound(file, store.get("project", projectId)?.data);
    void store.uploads.add([file], { projectId, silentOnly, mayAsk: silentOnly, goal: { to: "frame", sceneId: id } });
  }
}

/** The file itself, while it is still on its way in. */
export function usePending(scene: Scene): Incoming | null {
  return useIncoming().find(({ goal }) => goal.to === "frame" && goal.sceneId === scene.id) ?? null;
}
