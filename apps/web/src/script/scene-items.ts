import type { Store } from "../store";
import { isLocked, type Scene } from "../story/read";
import { joinWithNext, remove, STATUS_NAMES } from "../story/scene-actions";
import { duplicateScenes, type SceneStatus, setStatus } from "../story/scenes";
import type { MenuItem } from "../ui";
import { openScene } from "./open";
import type { ScriptUi } from "./ui-state";

const STATUS_KEYS = { open: "o", revise: "r", approved: "a" } as const;
const STATUSES: readonly SceneStatus[] = ["open", "revise", "approved"];

/** Open, Revise and Approved. An approved scene can only go back to Revise. */
export function statusItems(store: Store, scene: Scene): MenuItem[] {
  const offered = STATUSES.filter((status) => !isLocked(scene) || status !== "open");
  return offered.map((status) => ({
    id: status,
    label: STATUS_NAMES[status],
    keys: STATUS_KEYS[status],
    checked: scene.data.status === status,
    onSelect: () => setStatus(store, [scene.id], status),
  }));
}

/** What can be done with a scene, for its menu in the script and on its card. */
export function sceneItems(store: Store, scene: Scene, ui: ScriptUi, focus: (field: "action" | "sound") => void): MenuItem[] {
  const { id, data } = scene;
  const add = (field: "action" | "sound", label: string): MenuItem[] =>
    data[field] || isLocked(scene)
      ? []
      : [{ id: field, label, onSelect: () => (ui.want(id, field), focus(field)) }];
  const items: MenuItem[] = [
    ...add("action", "Add action"),
    ...add("sound", "Add sound"),
    { id: "history", label: "History", keys: "h", onSelect: () => openScene(id, "history") },
    { id: "duplicate", label: "Duplicate", keys: "mod+d", onSelect: () => duplicateScenes(store, [id]) },
    ...(isLocked(scene) ? [] : [{ id: "join", label: "Join with the next", keys: "shift+m", onSelect: () => joinWithNext(store, id) }]),
    ...(isLocked(scene) ? [] : [{ id: "delete", label: "Delete", danger: true, onSelect: () => remove(store, [id]) }]),
  ];
  return items;
}

