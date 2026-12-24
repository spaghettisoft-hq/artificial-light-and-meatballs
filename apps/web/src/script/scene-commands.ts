import { type Command, useCommands } from "../shell/commands";
import { here } from "../shell/router";
import { useStore } from "../store";
import { scenesOf } from "../story/read";
import { joinWithNext, remove } from "../story/scene-actions";
import { addScene, duplicateScenes, setStatus } from "../story/scenes";
import { openScene } from "./open";
import { useScript } from "./ui-state";

/** The scene the film is on, which is what a key acts on when nothing is chosen. */
function currentScene(): string[] {
  const place = here();
  return place.kind === "project" && place.at.scene ? [place.at.scene] : [];
}

function toggleHistory(id: string): void {
  const place = here();
  openScene(id, place.kind === "project" && place.at.open === "history" ? "scene" : "history");
}

/** One key for each thing that can happen to a scene. `targets` is what is chosen, if the room has a choice. */
export function useSceneCommands(targets: () => string[] = currentScene, onAdded: (sceneId: string) => void = () => undefined): void {
  const store = useStore();
  const { projectId, ui } = useScript();
  const each = (act: (ids: string[]) => void) => () => {
    const ids = targets();
    if (ids.length > 0) act(ids);
  };
  const add = () => {
    const [last] = targets().slice(-1);
    const scenes = scenesOf(store, projectId);
    const at = scenes.findIndex(({ id }) => id === last);
    onAdded(addScene(store, projectId, at < 0 ? scenes.length : at + 1).sceneId);
  };
  const commands: Command[] = [
    { id: "approve", title: "Approve scene", group: "Scenes", keys: "a", run: each((ids) => setStatus(store, ids, "approved")) },
    { id: "revise", title: "Set scene to Revise", group: "Scenes", keys: "r", words: "unlock change", run: each((ids) => setStatus(store, ids, "revise")) },
    { id: "open-status", title: "Set scene to Open", group: "Scenes", keys: "o", run: each((ids) => setStatus(store, ids, "open")) },
    { id: "add-scene", title: "New scene", group: "Scenes", keys: "mod+enter", words: "add", run: add },
    { id: "duplicate", title: "Duplicate scene", group: "Scenes", keys: "mod+d", words: "copy", run: each((ids) => duplicateScenes(store, ids)) },
    { id: "join", title: "Join with the next scene", group: "Scenes", keys: "shift+m", words: "merge combine", run: each(([id]) => id && joinWithNext(store, id)) },
    { id: "history", title: "History of this scene", group: "Scenes", keys: "h", words: "versions restore", run: each(([id]) => id && toggleHistory(id)) },
    { id: "delete-scene", title: "Delete scene", group: "Scenes", keys: ["backspace", "delete"], words: "remove", run: each((ids) => remove(store, ids)) },
    { id: "replace", title: "Find and replace", group: "Script", keys: "mod+shift+f", words: "change everywhere rename search", run: () => ui.openReplace(true) },
  ];
  useCommands(commands.map((command) => ({ ...command, wins: true })));
}
