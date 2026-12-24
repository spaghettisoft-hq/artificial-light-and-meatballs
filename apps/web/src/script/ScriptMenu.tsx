import { useCallback, useRef, useSyncExternalStore } from "react";
import { type Store, useStore } from "../store";
import { addBeat, type Caret, isBlank, removeBeat, siblings } from "../story/beats";
import type { Beat, Scene } from "../story/read";
import { splitScene } from "../story/scenes";
import { type MenuItem, MenuList } from "../ui";
import { sceneItems, statusItems } from "./scene-items";
import { type ScriptUi, useScript } from "./ui-state";

/** One menu for the whole surface, opened by `/`, the plus beside a line, or a scene's dots. */
export function ScriptMenu({ moreForScene }: { moreForScene: ((store: Store, scene: Scene) => MenuItem[]) | undefined }) {
  const store = useStore();
  const { ui, keys, root } = useScript();
  const target = useSyncExternalStore(ui.subscribe, () => ui.menu);
  const anchor = useRef<HTMLElement | null>(null);
  if (target) anchor.current = target.anchor;
  const close = useCallback(() => ui.openMenu(null), [ui]);

  const change = (act: () => Caret | null | undefined) => {
    // The menu gives focus back as it closes. The caret moves after that.
    requestAnimationFrame(() => root.current && keys.change(root.current, act));
  };
  let items: MenuItem[] = [];
  let label = "Scene";
  if (target?.kind === "beat") {
    const beat = store.get("beat", target.id);
    label = "Add to this line";
    if (beat) items = beatItems({ store, ui, beat, change });
  } else if (target) {
    const scene = store.get("scene", target.id);
    const focus = (field: "action" | "sound") => change(() => ({ id: target.id, field, at: 0 }));
    if (scene) items = target.kind === "status" ? statusItems(store, scene) : [...(moreForScene?.(store, scene) ?? []), ...sceneItems(store, scene, ui, focus)];
  }
  return <MenuList open={target !== null && items.length > 0} onClose={close} anchor={anchor} label={label} items={items} align={target?.kind === "beat" ? "start" : "end"} />;
}

type BeatMenu = { store: Store; ui: ScriptUi; beat: Beat; change: (act: () => Caret | null | undefined) => void };

function beatItems({ store, ui, beat, change }: BeatMenu): MenuItem[] {
  const { id, data } = beat;
  const { sceneId } = data;
  const { index } = siblings(store, beat);
  const items: MenuItem[] = [];
  if (!data.action) {
    items.push({
      id: "action",
      label: "Action",
      onSelect: () => change(() => (ui.want(id, "action"), { id, field: "action", at: 0 })),
    });
  }
  items.push({
    id: "sound",
    label: "Sound",
    onSelect: () => change(() => (ui.want(sceneId, "sound"), { id: sceneId, field: "sound", at: store.get("scene", sceneId)?.data.sound.length ?? 0 })),
  });
  if (data.line.trim()) items.push({ id: "ways", label: "Another way to say it", keys: "tab", onSelect: () => ui.openAlternates(id) });
  items.push({
    id: "scene",
    label: "New scene",
    keys: "mod+enter",
    onSelect: () =>
      change(() => {
        const made = splitScene(store, sceneId, isBlank(beat) ? index : index + 1);
        return made && { id: made.sceneId, field: "title", at: 0 };
      }),
  });
  if (!isBlank(beat)) {
    items.push(
      { id: "below", label: "Line below", keys: "enter", divide: true, onSelect: () => change(() => caretAt(addBeat(store, sceneId, index + 1))) },
      { id: "delete", label: "Delete line", danger: true, onSelect: () => removeBeat(store, id) },
    );
  }
  return items;
}

const caretAt = (id: string | null): Caret | null => (id ? { id, field: "line", at: 0 } : null);

