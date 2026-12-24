import { useEffect } from "react";
import { here, usePlace } from "../shell/router";
import { useSelect, useStore } from "../store";
import { beatsOf, scenesOf, timesOf } from "../story/read";
import { findField, placeCaret } from "./fields";

/** Only the order of a scene's lines, so a card does not render again for each letter in them. */
export function useBeatIds(sceneId: string): string[] {
  return useSelect((store) => {
    const scene = store.get("scene", sceneId);
    return scene ? beatsOf(store, scene).map(({ id }) => id) : [];
  });
}

export const useFps = (projectId: string): number => useSelect((store) => store.get("project", projectId)?.data.fps ?? 24);

export function useSceneFrames(projectId: string, sceneId: string): number {
  return useSelect((store) => timesOf(store, projectId).scenes.get(sceneId)?.frames ?? 0);
}

/**
 * Brings the scene or line in the address into view, unless he is already working in the page. On the
 * wall that is the whole card, never a line inside it.
 */
export function useArrival(root: React.RefObject<HTMLElement | null>, { isShown = true, byCard = false } = {}): void {
  const place = usePlace();
  const { scene, beat } = place.kind === "project" ? place.at : {};
  useEffect(() => {
    const page = root.current;
    if (!page || !isShown || page.contains(document.activeElement)) return undefined;
    const find = (name: string, id: string | undefined) => (id ? page.querySelector(`[data-${name}="${CSS.escape(id)}"]`) : null);
    const target = (byCard ? null : find("beat", beat)) ?? find("scene", scene);
    if (!target) return undefined;
    const show = () => target.scrollIntoView({ block: "nearest" });
    // A dropped card starts its flight home after this render. It is measured where it lands.
    const frame = requestAnimationFrame(() => {
      const flights = target.getAnimations?.() ?? [];
      if (flights.length === 0) show();
      else void Promise.allSettled(flights.map(({ finished }) => finished)).then(show);
    });
    return () => cancelAnimationFrame(frame);
  }, [root, scene, beat, isShown, byCard]);
}

/** Puts the caret in the line the film is on, for Return with nothing focused. */
export function useEditHere(root: React.RefObject<HTMLElement | null>): () => void {
  const store = useStore();
  return () => {
    const place = here();
    const page = root.current;
    if (place.kind !== "project" || !page) return;
    const scene = store.get("scene", place.at.scene) ?? scenesOf(store, place.id)[0];
    const beat = place.at.beat ?? (scene && beatsOf(store, scene)[0]?.id);
    const field = (beat && findField(page, { id: beat, field: "line" })) || (scene && findField(page, { id: scene.id, field: "title" }));
    if (field) placeCaret(field, field.value.length);
  };
}
