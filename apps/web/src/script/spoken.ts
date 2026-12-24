import { useEffect } from "react";
import { beatAt } from "../film";
import { prefersReducedMotion } from "../motion";
import { useProjectFilm } from "../player/project/project-film";
import { useCommands } from "../shell/commands";
import { here, moveTo } from "../shell/router";
import { isTyping } from "../ui";

/** After he scrolls, the page stays where he put it for this long. */
const HANDS_OFF_MS = 4000;

/**
 * While the film plays, the line being said lights up, in the script and on its card, and the page
 * keeps it in sight. It writes to the elements directly, because a render on every line of a film
 * would cost frames the picture needs.
 */
export function useSpokenLine(root: React.RefObject<HTMLElement | null>, projectId: string): void {
  const { player } = useProjectFilm(projectId);
  useCommands([{ id: "play-here", title: "Play while writing", group: "Playback", keys: "mod+p", run: () => player.toggle() }]);

  useEffect(() => {
    const page = root.current;
    if (!page) return undefined;
    const project = page.closest<HTMLElement>(".project");
    let lit: { beatId: string; elements: Element[] } | null = null;
    let scrolledAt = 0;

    const light = (beatId: string | undefined, sceneId: string | undefined) => {
      if (lit?.beatId === beatId && lit?.elements.every((element) => element.isConnected)) return;
      for (const element of lit?.elements ?? []) element.removeAttribute("data-spoken");
      lit = null;
      if (!beatId || !sceneId) return;
      const line = page.querySelector(`[data-beat="${CSS.escape(beatId)}"]`);
      const card = page.querySelector(`[data-card="${CSS.escape(sceneId)}"]`);
      const elements = [line, card].filter((element) => element !== null);
      for (const element of elements) element.setAttribute("data-spoken", "");
      lit = { beatId, elements };
      if (performance.now() - scrolledAt > HANDS_OFF_MS && !isTyping(document.activeElement)) {
        (card ?? line)?.scrollIntoView({ block: "nearest", behavior: prefersReducedMotion() ? "instant" : "smooth" });
      }
    };
    const follow = () => {
      const { film, status } = player.getState();
      const beat = film && beatAt(film, player.frame);
      const isPlaying = status === "playing";
      project?.toggleAttribute("data-playing", isPlaying);
      light(isPlaying ? beat?.id : undefined, beat?.sceneId);
      // At rest, the marked line is the one under the playhead, unless he is in the words himself.
      const place = here();
      if (isPlaying || !beat || place.kind !== "project" || place.at.beat === beat.id || page.contains(document.activeElement)) return;
      // He came by a link to another scene, and the playhead is not there yet. Once it is, the address has its frame.
      if (place.at.f === undefined && place.at.scene !== undefined && place.at.scene !== beat.sceneId) return;
      moveTo({ scene: beat.sceneId, beat: beat.id });
    };
    const scrolled = () => {
      scrolledAt = performance.now();
    };
    const stops = [player.onFrame(follow), player.subscribe(follow)];
    page.addEventListener("wheel", scrolled, { passive: true });
    page.addEventListener("touchmove", scrolled, { passive: true });
    return () => {
      for (const stop of stops) stop();
      page.removeEventListener("wheel", scrolled);
      page.removeEventListener("touchmove", scrolled);
      project?.removeAttribute("data-playing");
      light(undefined, undefined);
    };
  }, [root, player]);
}
