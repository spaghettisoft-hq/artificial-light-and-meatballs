import { useRef } from "react";
import { type Command, useCommands } from "../shell/commands";
import { type FilmPlayer, skipTarget } from "./player";
import { type GapChange, GapTrimmer, TRIM_FRAMES } from "./trim";

export type PlayerKeyActions = {
  /** `N`. Playback has already paused on this frame. */
  onNote?: (frame: number) => void;
  /** `1` to `4`. */
  onPick?: (number: number) => void;
  /** `,` and `.` */
  onGap?: (change: GapChange) => void;
  onCaptions?: () => void;
  onFullscreen?: () => void;
  onScreening?: () => void;
};

/** Playback keys, in the same registry as every other key in ALM, so `?` and Cmd+K know them. */
export function usePlayerKeys(player: FilmPlayer, actions: PlayerKeyActions = {}): void {
  const trimmer = useRef<{ player: FilmPlayer; trimmer: GapTrimmer }>(undefined);
  const trim = (frames: number): void => {
    if (trimmer.current?.player !== player) {
      trimmer.current = { player, trimmer: new GapTrimmer(player) };
    }
    trimmer.current.trimmer.trim(frames, (change) => actions.onGap?.(change));
  };
  useCommands([...playback(player), ...optional(player, actions, trim)]);
}

const group = "Playback";

function playback(player: FilmPlayer): Command[] {
  const second = Math.round(player.getState().film?.fps ?? 24);
  const skip = (direction: 1 | -1) => (): void => {
    const { film } = player.getState();
    if (film) player.seek(skipTarget(film, player.frame, direction));
  };
  return [
    { id: "play", title: "Play or pause", group, keys: "space", run: once(() => player.toggle()) },
    { id: "backwards", title: "Play backwards, then faster", group, keys: "j", keyOnly: true, run: once(() => player.shuttle(-1)) },
    { id: "pause", title: "Pause", group, keys: "k", keyOnly: true, run: () => player.pause() },
    { id: "forwards", title: "Play, then faster", group, keys: "l", keyOnly: true, run: once(() => player.shuttle(1)) },
    { id: "frame-back", title: "Back one frame", group, keys: "arrowleft", keyOnly: true, run: () => player.step(-1) },
    { id: "frame-on", title: "Forward one frame", group, keys: "arrowright", keyOnly: true, run: () => player.step(1) },
    { id: "second-back", title: "Back one second", group, keys: "shift+arrowleft", keyOnly: true, run: () => player.step(-second) },
    { id: "second-on", title: "Forward one second", group, keys: "shift+arrowright", keyOnly: true, run: () => player.step(second) },
    { id: "scene-back", title: "Previous scene", group, keys: "arrowup", keyOnly: true, run: skip(-1) },
    { id: "scene-on", title: "Next scene", group, keys: "arrowdown", keyOnly: true, run: skip(1) },
    { id: "film-start", title: "Go to the start", group, keys: "home", run: () => player.seek(0) },
    { id: "film-end", title: "Go to the end", group, keys: "end", run: () => player.seek(Number.MAX_SAFE_INTEGER) },
    { id: "mark-in", title: "Play from here", group, keys: "i", words: "in point range", run: () => player.setIn() },
    { id: "mark-out", title: "Play up to here", group, keys: "o", words: "out point range", run: () => player.setOut() },
    { id: "mark-clear", title: "Play the whole film", group, keys: "x", words: "clear range", run: () => player.clearRange() },
    { id: "mute", title: "Mute or unmute", group, keys: "m", words: "sound", run: once(() => player.setMuted(!player.getState().muted)) },
  ];
}

/** Only what the screen can do. A key that does nothing should not be on the sheet. */
function optional(player: FilmPlayer, actions: PlayerKeyActions, trim: (frames: number) => void): Command[] {
  const { onNote, onPick, onGap, onCaptions, onFullscreen, onScreening } = actions;
  const note = (): void => {
    player.pause();
    onNote?.(player.frame);
  };
  return [
    ...(onGap
      ? [
          { id: "gap-less", title: "Shorten the pause before this line", group: "Timing", keys: ",", run: () => trim(-TRIM_FRAMES) },
          { id: "gap-more", title: "Lengthen the pause before this line", group: "Timing", keys: ".", run: () => trim(TRIM_FRAMES) },
        ]
      : []),
    ...(onNote ? [{ id: "note", title: "Leave a note here", group, keys: "n", run: note }] : []),
    ...(onPick
      ? [1, 2, 3, 4].map((take) => ({
          id: `pick-${take}`,
          title: `Pick take ${take}`,
          group: "Takes",
          keys: String(take),
          run: () => onPick(take),
        }))
      : []),
    ...(onCaptions ? [{ id: "captions", title: "Captions", group, keys: "s", words: "subtitles", run: once(onCaptions) }] : []),
    ...(onFullscreen ? [{ id: "fullscreen", title: "Full screen", group, keys: "f", run: once(onFullscreen) }] : []),
    ...(onScreening
      ? [{ id: "screening", title: "Dim the house lights", group, keys: "shift+f", words: "screening theater", run: once(onScreening) }]
      : []),
  ];
}

/** A held key repeats. For a switch, that would flicker. */
function once(run: () => void): () => void {
  return () => {
    const { event } = window;
    if (!(event instanceof KeyboardEvent && event.repeat)) run();
  };
}
