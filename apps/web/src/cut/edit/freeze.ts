import { boxAt, type Film, OUTRO, PICTURE_TRACK, SOUND_TRACK, SCORE_TRACK, type Segment, type SoundClip, VOICE_TRACK } from "../../film";
import { type DataOf, type Mix, newId, type Section } from "../../protocol";
import { cutName } from "../family/names";
import type { SoundPiece, Track } from "./shots";

type CutData = DataOf<"cut">;

/** The usual level for the web. Broadcast wants it quieter. */
export const TARGETS = { web: -14, broadcast: -24 } as const;
/** Far enough down to hear every word, and the music is still there. */
const DUCK_DB = -12;

type From = {
  film: Film;
  number: number;
  /** The scores and levels to carry on with. */
  mix: Mix | undefined;
  /** The scenes it is made from, and the version of each. */
  basis: CutData["basis"];
};

/** The live film as it is right now, as a cut that no longer changes with the script. */
export function freeze({ film, number, mix, basis }: From): CutData {
  const isScene = (id: string | undefined) => id !== undefined && id in basis;
  const sections: Section[] = [];
  for (const segment of film.segments) {
    const scene = isScene(segment.sceneId) ? { sceneId: segment.sceneId as string } : {};
    const last = sections.at(-1);
    if (last && holdsOn(segment, last)) last.frames += segment.frames;
    else sections.push({ ...sectionOf(segment), ...scene });
  }
  return {
    name: cutName(number),
    number,
    status: "draft",
    sections,
    mix: mixOf(film, mix),
    ...(film.overlays.length > 0 && { signs: film.overlays.map(({ at, frames, template, text }) => ({ id: newId(), at, frames, template, text })) }),
    ...(film.captions.length > 0 && { captions: film.captions.map(({ at, frames, text }) => ({ id: newId(), at, frames, text })) }),
    format: { width: film.width, height: film.height, fps: film.fps },
    basis,
    ...(film.look && { look: film.look }),
  };
}

/** A clip that ran out and froze is one shot. A cut works out the freeze by itself. */
function holdsOn({ picture, id }: Segment, last: Section): boolean {
  return picture.type === "video" && picture.hold === true && id.endsWith("/hold") && last.type === "clip" && !last.hold && last.assetId === picture.assetId;
}

function sectionOf({ id: name, picture, frames }: Segment): Section {
  // It is in no scene, so this is what a comparison knows it by.
  const id = name === OUTRO ? OUTRO : newId();
  if (picture.type === "card") {
    const { template, text, background, logo } = picture;
    return { id, type: "card", template, text, frames, ...(background && { background }), ...(logo && { logoAssetId: logo }) };
  }
  if (picture.type === "still") {
    const move = picture.move && { from: boxAt(picture, 0), to: boxAt(picture, frames) };
    return { id, type: "still", assetId: picture.assetId, frames, ...(move && { move }) };
  }
  const { assetId, in: start, fit, hold } = picture;
  return { id, type: "clip", assetId, in: start, frames, fit, muted: true, ...(hold && { hold }) };
}

const NO_CLIPS = { gainDb: 0, muted: false, solo: false };
/** The track that holds what is heard in the takes themselves. */
export const TAKES = { id: "takes", role: "dialogue", name: "Takes", ...NO_CLIPS } as const;

function mixOf(film: Film, before: Mix | undefined): Mix {
  const track = (id: string, role: Track["role"], name: string, wanted: (sound: SoundClip) => boolean): Track[] => {
    const clips = film.sounds.filter(wanted).map(pieceOf);
    const old = before?.tracks.find((each) => each.id === id);
    return clips.length ? [{ id, role, name, ...NO_CLIPS, ...(old && { gainDb: old.gainDb }), clips }] : [];
  };
  const score = before?.tracks.find(({ id }) => id === SCORE_TRACK);
  return {
    tracks: [
      ...track("voices", "voice", "Voices", ({ trackId }) => trackId === VOICE_TRACK),
      ...track(TAKES.id, TAKES.role, TAKES.name, ({ trackId, speech }) => trackId === PICTURE_TRACK && speech),
      ...track("effects", "effects", "Effects", ({ trackId, speech }) => trackId === SOUND_TRACK || (trackId === PICTURE_TRACK && !speech)),
      ...(score ? [score] : []),
    ],
    scores: before?.scores ?? [],
    ...(before?.activeScoreId && { activeScoreId: before.activeScoreId }),
    duckDb: before && before.duckDb < 0 ? before.duckDb : DUCK_DB,
    targetLufs: before?.targetLufs ?? TARGETS.web,
  };
}

const pieceOf = ({ assetId, at, in: start, frames, gainDb, fadeIn, fadeOut }: SoundClip): SoundPiece => ({ assetId, at, in: start, frames, gainDb, fadeIn, fadeOut });
