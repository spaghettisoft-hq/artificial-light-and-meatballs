import "./script.css";
import { type ReactNode, useEffect, useMemo, useRef } from "react";
import { moveTo } from "../shell/router";
import { type Store, useSelect, useStore } from "../store";
import { beatsOf, type Scene, timesOf } from "../story/read";
import type { MenuItem } from "../ui";
import { recoverDrafts } from "./drafts";
import { type FieldAt, fieldAt, findField, placeCaret } from "./fields";
import { ScriptKeys } from "./keys";
import { Replace } from "./Replace";
import { useSpokenLine } from "./spoken";
import { ScriptMenu } from "./ScriptMenu";
import { ScriptContext, type ScriptTools, ScriptUi } from "./ui-state";

type ScriptSurfaceProps = {
  projectId: string;
  className?: string;
  /** What a room adds to a scene's menu. */
  moreForScene?: (store: Store, scene: Scene) => MenuItem[];
  children: ReactNode;
};

/** Everything that shows script text goes inside one. It holds the keys, the menus and the caret. */
export function ScriptSurface({ projectId, className = "", moreForScene, children }: ScriptSurfaceProps) {
  const store = useStore();
  const root = useRef<HTMLDivElement>(null);
  const tools = useMemo((): ScriptTools => {
    const ui = new ScriptUi();
    const keys = new ScriptKeys(store, projectId, ui);
    return { projectId, ui, keys, root, onKeyDown: keys.onKeyDown, onPaste: keys.onPaste };
  }, [store, projectId]);
  const onFocus = useCaretMemory(root, store);
  useSpokenLine(root, projectId);
  const isHere = useSelect((each) => each.hasProject(projectId));
  useEffect(() => {
    if (isHere) recoverDrafts(store);
  }, [store, isHere]);

  return (
    <ScriptContext value={tools}>
      <div
        ref={root}
        className={`script ${className}`}
        onFocus={(event) => {
          const at = fieldAt(event.target);
          if (!at) return;
          onFocus(at, event.target);
          follow(store, projectId, at);
        }}
      >
        {children}
        <ScriptMenu moreForScene={moreForScene} />
        <Replace />
      </div>
    </ScriptContext>
  );
}

/** Keeps the stage and the address on the line he is working on. */
function follow(store: Store, projectId: string, at: FieldAt): void {
  const beat = at.kind === "beat" ? store.get("beat", at.id) : undefined;
  const sceneId = beat?.data.sceneId ?? at.id;
  const { scenes, beats } = timesOf(store, projectId);
  const f = (beat ? beats.get(beat.id) : scenes.get(sceneId))?.at;
  moveTo({ scene: sceneId, beat: beat?.id, f });
}

/**
 * Undo can take away the line he is typing in. The caret then goes to the line above it, so the
 * hands never have to find the page again.
 */
function useCaretMemory(root: React.RefObject<HTMLElement | null>, store: Store) {
  const last = useRef<{ element: Element; at: FieldAt; above: FieldAt | null } | null>(null);
  useEffect(() => {
    let frame = 0;
    const check = () => {
      const { current } = last;
      if (!current || current.element.isConnected || document.activeElement !== document.body || !root.current) return;
      last.current = null;
      // His words can be on a new line of their own, when the old one could not come back.
      const moved = store.movedTo(current.at.id);
      const goal = moved === undefined ? current.above : { ...current.at, id: moved };
      const field = goal && findField(root.current, goal);
      if (field) placeCaret(field, field.value.length);
    };
    const stop = store.subscribe(() => {
      cancelAnimationFrame(frame);
      frame = requestAnimationFrame(check);
    });
    return () => {
      stop();
      cancelAnimationFrame(frame);
    };
  }, [root, store]);

  return (at: FieldAt, element: Element) => {
    const beat = at.kind === "beat" ? store.get("beat", at.id) : undefined;
    const scene = store.get("scene", beat?.data.sceneId ?? at.id);
    const beats = scene ? beatsOf(store, scene) : [];
    const above = beats[beats.findIndex(({ id }) => id === beat?.id) - 1];
    const fallback: FieldAt | null = scene ? { kind: "scene", id: scene.id, field: "title" } : null;
    last.current = { element, at, above: above ? { kind: "beat", id: above.id, field: "line" } : fallback };
  };
}

