import { useEffect, useLayoutEffect, useState, useSyncExternalStore } from "react";
import type { Film } from "../film";
import { FilmPlayer, type PlayerOptions, type PlayerState } from "./player";

/**
 * Makes one player and keeps it showing `film`. Call it high up, once per project, so
 * changing rooms keeps the frame. `options` are read only the first time.
 */
export function usePlayer(film: Film | undefined, options?: PlayerOptions): FilmPlayer {
  const [player, setPlayer] = useState(() => new FilmPlayer(options));
  useEffect(() => {
    // React may unmount and mount again straight away while developing.
    if (player.isDisposed) setPlayer(new FilmPlayer(options));
    return () => player.dispose();
    // `options` is left out on purpose. A new object each render must not remake the player.
  }, [player]);
  useLayoutEffect(() => {
    if (film && !player.isDisposed) player.setFilm(film);
  }, [player, film]);
  return player;
}

/** What the player is doing. Rerenders on change, but not on every frame. */
export function usePlayerState(player: FilmPlayer): PlayerState {
  return useSyncExternalStore(player.subscribe, player.getState);
}

/** The frame on screen. Rerenders every frame, so use it in the smallest component you can. */
export function useFrame(player: FilmPlayer): number {
  return useSyncExternalStore(player.onFrame, () => player.frame);
}
