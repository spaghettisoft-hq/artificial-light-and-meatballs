import { useEffect, useRef } from "react";
import type { Film, Span } from "../../film";
import { beatAt, OUTRO, sceneAt } from "../../film";
import { moveTo, type Spot, usePlace } from "../../shell/router";
import { isTyping } from "../../ui/keys";
import type { FilmPlayer } from "../player";
import { usePlayerState } from "../use-player";

const SETTLE_MS = 250;

type Mark = { [K in "scene" | "beat" | "f"]?: Spot[K] | undefined };

/**
 * Ties the playhead to the URL, in both directions. Picking a scene or a line in any room
 * moves the playhead there. While it plays, the URL follows the scene and the line, so a
 * room can light them with `useSpot`. Stopping writes the exact frame, so the app comes
 * back to it.
 *
 * `isWhole` is false until this device has all of the film. Before that the scene in the address may be missing,
 * and the playhead would write its own place over it.
 */
export function usePlaceInFilm(player: FilmPlayer, isWhole: boolean): void {
  const place = usePlace();
  const at: Spot = place.kind === "project" ? place.at : {};
  const { film } = usePlayerState(player);
  const ready = isWhole && film !== undefined && film.frames > 0;
  /** What we last wrote, so our own writing is not mistaken for a request. */
  const written = useRef<Mark>({});
  const whole = useRef(isWhole);
  useEffect(() => {
    whole.current = isWhole;
  });
  const { scene, beat, f, t } = at;
  /** The film has the scene he asks for. It may get here a moment after the rest. */
  const isKnown = scene === undefined || film?.scenes.some(({ id }) => id === scene) === true;

  useEffect(() => {
    const now = player.getState().film;
    if (!ready || !now || !isKnown) return;
    const last = written.current;
    const start = scene === undefined ? 0 : now.scenes.find(({ id }) => id === scene)?.at;
    if (t !== undefined && start !== undefined) {
      player.seek(start + Math.round(t * now.fps));
      // From here on it is a place like any other.
      written.current = markOf(player);
      moveTo({ t: undefined, ...written.current });
      return;
    }
    const asked = { scene, beat, f } as Mark;
    written.current = asked;
    if (scene === last.scene && beat === last.beat && f === last.f) return;
    const frame = frameFor(now, asked, last, markOf(player));
    if (frame !== undefined && frame !== player.frame) player.seek(frame);
  }, [player, ready, isKnown, scene, beat, f, t]);

  useEffect(() => {
    let timer = 0;
    let shown = markOf(player);
    const write = (): void => {
      // While the director types, the spot belongs to the line he is on.
      if (!whole.current || isTyping(document.activeElement)) return;
      const spot = markOf(player);
      written.current = spot;
      moveTo(spot);
    };
    const stops = [
      player.onFrame(() => {
        const now = markOf(player);
        const playing = player.getState().status === "playing";
        // While it plays, only a new line is worth writing. Safari limits how often it can be done.
        if (playing && now.beat === shown.beat && now.scene === shown.scene) return;
        shown = now;
        window.clearTimeout(timer);
        timer = window.setTimeout(write, playing ? 0 : SETTLE_MS);
      }),
      player.subscribe(() => {
        if (player.getState().status === "playing" || player.frame === written.current.f) return;
        window.clearTimeout(timer);
        timer = window.setTimeout(write, SETTLE_MS);
      }),
    ];
    return () => {
      window.clearTimeout(timer);
      for (const stop of stops) stop();
    };
  }, [player]);
}

function markOf(player: FilmPlayer): Mark {
  const { film } = player.getState();
  const { frame } = player;
  const under = film && sceneAt(film, frame)?.id;
  // The brand's ending is no scene he can go to.
  const scene = under === OUTRO ? undefined : under;
  const beat = film && beatAt(film, frame)?.id;
  // Said even when there is none. `moveTo` keeps what it is not told about, and a line left over
  // from the scene before would read as a request to go back to it.
  return { scene, beat, f: frame };
}

/**
 * The frame a spot asks for, if it asks for one. An exact frame counts if it is inside the
 * line or scene that was picked. A room that only marks the line the playhead is already on
 * is not asking for anything, or every scrub would be thrown back to the start of a line.
 */
export function frameFor(film: Film, asked: Mark, last: Mark, here: Mark): number | undefined {
  const isMark = asked.f === last.f && asked.scene === here.scene;
  if (isMark && (asked.beat === here.beat || asked.beat === last.beat)) return undefined;
  const within = (span: Span): number => {
    const { f } = asked;
    const inside = f !== undefined && f !== last.f && f >= span.at && f < span.at + span.frames;
    return inside ? f : span.at;
  };
  const beat = asked.beat !== last.beat && film.beats.find(({ id }) => id === asked.beat);
  if (beat) return within(beat);
  const scene = asked.scene !== last.scene && film.scenes.find(({ id }) => id === asked.scene);
  if (scene) return within(scene);
  return asked.f === last.f ? undefined : asked.f;
}
