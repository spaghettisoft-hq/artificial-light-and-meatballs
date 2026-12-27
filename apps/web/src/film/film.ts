import type { Bookend, FilmLook } from "./look";
import type { Box, Fit, Rights, SceneData, TrackRole } from "./types";

/**
 * A film that can be played now. Every position and length is a whole number of
 * frames at `fps`. Absent values are left out, never null, except `activeScoreId`.
 */
export type Film = {
  /** The project or cut it came from. */
  id: string;
  fps: number;
  width: number;
  height: number;
  /** Always the sum of the segments and the sum of the scenes. */
  frames: number;
  /** The picture. Contiguous, in order, covering every frame. */
  segments: Segment[];
  /** Words drawn over the picture, such as a sign or a name. */
  overlays: Overlay[];
  sounds: SoundClip[];
  tracks: FilmTrack[];
  scores: FilmScore[];
  activeScoreId: string | null;
  duckDb: number;
  /** Where speech is, so where the music steps back. */
  ducks: Span[];
  /** Where the music is silent, whatever is playing. Left out when it never stops. */
  stops?: Span[];
  captions: Caption[];
  /** Places that wait for a click. Playback holds on frame `at`. */
  cues: Cue[];
  scenes: SceneSpan[];
  beats: BeatSpan[];
  shots: ShotSpan[];
  /** Facts about every asset the film uses, by asset id. */
  media: Record<string, Media>;
  /** The type and the colors of its words. Left out when they are ALM's own. */
  look?: FilmLook;
};

export type Span = { at: number; frames: number };

export type Segment = Span & {
  id: string;
  picture: Picture;
  sceneId?: string;
  shotId?: string;
  takeId?: string;
};

export type Picture = VideoPicture | StillPicture | CardPicture;

export type Focus = { x: number; y: number };

export type VideoPicture = {
  type: "video";
  assetId: string;
  /** First frame shown, counted at the film's fps. */
  in: number;
  fit: Fit;
  /** Freeze on `in` for the whole segment. */
  hold?: true;
  /** What stays in view when the picture is cropped. The middle when it is left out. */
  focus?: Focus;
};

/** `offset` and `frames` place this segment inside a longer move. */
export type StillMove = {
  from: Box;
  to: Box;
  ease: "smooth" | "linear";
  offset: number;
  frames: number;
};

/** It fills the frame, or shows all of itself when `fit` says so. */
export type StillPicture = { type: "still"; assetId: string; move?: StillMove; focus?: Focus; fit?: "contain" };

export type CardPicture = {
  type: "card";
  template: string;
  text: Record<string, string>;
  /** A colour (`#0b0b0d`) or an asset id. */
  background?: string;
  /** The asset id of a brand's mark. */
  logo?: string;
  /** The file of its typeface. */
  font?: string;
};

/** A card with no background, on top of whatever is playing. */
export type Overlay = Span & { id: string; template: string; text: Record<string, string> };

export type SoundClip = Span & {
  id: string;
  trackId: string;
  assetId: string;
  in: number;
  gainDb: number;
  fadeIn: number;
  fadeOut: number;
  /** Speech makes the music step back. */
  speech: boolean;
};

export type FilmTrack = {
  id: string;
  role: TrackRole;
  name: string;
  gainDb: number;
  muted: boolean;
  solo: boolean;
};

/** A score starts at frame 0 and runs under the whole film. */
export type FilmScore = { id: string; name: string; assetId: string; rights: Rights };
export type Caption = Span & { text: string; speaker?: string };
/** A picture nobody speaks over has no beat, and in a talk it still waits. */
export type Cue = { at: number; beatId?: string; label?: string };

/** The brand's ending after the last scene, where the script has none. It stands among the scenes, and is none. */
export const OUTRO = "outro";

export type SceneSpan = Span & {
  id: string;
  number: number;
  title: string;
  status: SceneData["status"];
  /** Frames held after the last beat to reach the scene's minimum. */
  tail: number;
  /** The brand's own start or end, when that plays here. */
  bookend?: Bookend;
};

/** `at` is where the beat starts, after its gap. */
export type BeatSpan = Span & {
  id: string;
  sceneId: string;
  gap: number;
  /** Frames its voice runs past the end of the beat, when a length was set too short for it. */
  overrun?: number;
  line: string;
  speaker?: string;
};

export type ShotSpan = Span & { id: string; sceneId: string; takeId?: string };

export type Media = {
  sha256: string;
  mime: string;
  media: "video" | "image" | "audio" | "document";
  frames?: number;
  fps?: number;
  width?: number;
  height?: number;
  poster?: string;
  proxy?: string;
  peaks?: string;
  /** A video's sound in a file of its own. */
  sound?: string;
  /** Which effects were put on it, when ALM did that. */
  fxStackHash?: string;
};

/** Track ids the live film makes for itself. */
export const VOICE_TRACK = "voice";
export const PICTURE_TRACK = "picture";
/** A brand's own sounds, where the script asks for one. */
export const SOUND_TRACK = "sounds";
/** The mixer channel the active score plays through. A cut's track with this id sets its level. */
export const SCORE_TRACK = "score";
