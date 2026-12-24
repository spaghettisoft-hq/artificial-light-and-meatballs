import { captionsFor, clipFrames, type Entity } from "../../film";
import { EntityIndex } from "../../film/index-entities";
import type { Peaks } from "../../media/loudness";
import { newId } from "../../protocol";
import { type Edit, lengthOf, shotsOf } from "../edit/shots";
import { framesOf, hasTimeFor, type Sound, spokenIn, wordsIn } from "./heard";
import { legible, readable } from "./reading";
import { type Heard, scriptOf } from "./said";

export type Caption = NonNullable<Edit["captions"]>[number];

/** Lines, spread over the frames in which somebody speaks, by how long they are. */
function spread(lines: readonly string[], spoken: readonly number[]): Omit<Caption, "id">[] {
  const letters = lines.reduce((sum, line) => sum + line.length, 0);
  let said = 0;
  const timed = lines.map((line, index) => {
    const at = Math.floor((said / letters) * spoken.length);
    said += line.length;
    return { id: String(index), sceneId: "", gap: 0, at, frames: Math.floor((said / letters) * spoken.length) - at, line };
  });
  return captionsFor(timed).flatMap(({ at, frames, text }) => {
    const [first, last] = [spoken[at], spoken[at + frames - 1]];
    return first === undefined || last === undefined ? [] : [{ at: first, frames: last + 1 - first, text }];
  });
}

/** Captions from the script, each at the moment it is heard in this cut. `peaks` says when somebody speaks. */
export function captionsFromScript(edit: Edit, entities: readonly Entity[], fps: number, peaks: (assetId: string) => Peaks | undefined = () => undefined): Caption[] {
  const index = new EntityIndex(entities);
  const { recorded, film, scenes } = scriptOf(edit, index);
  const soundOf = ({ assetId, ...place }: Heard): Sound => {
    const asset = index.asset(assetId);
    return { ...place, fps, length: asset && clipFrames(asset, fps), peaks: peaks(assetId) };
  };
  /** Nobody speaks in no time. Then the loud moments are something else, and the words go over all of it. */
  const timed = (lines: string[], spoken: number[], all: number[]) => {
    const isEnough = hasTimeFor(lines.join("").length, spoken, fps);
    return lines.length === 0 || spoken.length === 0 ? [] : spread(lines, isEnough ? spoken : all);
  };

  const known = recorded.flatMap(({ heard, text }) => {
    const sound = soundOf(heard);
    const line = wordsIn(text, sound);
    return timed(line ? [line] : [], spokenIn(sound), framesOf(heard));
  });
  const spoken = [...new Set(film.flatMap((heard) => spokenIn(soundOf(heard))))].sort((a, b) => a - b);
  const shots = shotsOf(edit);
  const fromScenes = scenes.flatMap(({ sceneId, lines }) => {
    const all = shots.flatMap(({ section, was }) => (section.sceneId === sceneId ? framesOf(was) : []));
    const own = new Set(all);
    return timed(lines, spoken.filter((frame) => own.has(frame)), all);
  });
  const captions = [...known, ...fromScenes].sort((a, b) => a.at - b.at).map((caption): Caption => ({ id: newId(), ...caption }));
  return readable(captions, fps, lengthOf(edit));
}

/** Whether today's script is all there is to say what was recorded in some of this cut. */
export const isGuess = (edit: Edit, entities: readonly Entity[]): boolean => scriptOf(edit, new EntityIndex(entities)).isGuess;

/** Changes the words of one caption, and gives them the time they need now. The others keep the time they have. */
export function reword(edit: Edit, id: string, text: string, fps: number): Edit {
  const { captions = [] } = edit;
  const next = captions[captions.findIndex((caption) => caption.id === id) + 1];
  return { ...edit, captions: captions.map((caption) => (caption.id === id ? legible({ ...caption, text }, next?.at ?? lengthOf(edit), fps) : caption)) };
}

export const captionAt = (captions: readonly Caption[], frame: number): Caption | undefined => captions.find(({ at, frames }) => frame >= at && frame < at + frames);
