import { buildFilm, clipFrames, type Entity } from "../film";
import type { Peaks } from "../media/loudness";
import { type Edit, putTogether, shotsOf } from "./edit/shots";
import { captionsFromScript } from "./words/captions";
import { spokenIn } from "./words/heard";

/** After the last word a face still has something to say. In seconds. */
const AIR = 0.5;
/** Less than this is no dead air. */
const WORTH_IT = 0.25;

type Seen = {
  /** The film with everything in it, as it is now. */
  entities: readonly Entity[];
  projectId: string;
  fps: number;
  peaks: (assetId: string) => Peaks | undefined;
};

/**
 * Takes the dead time off the end of each clip. A model makes no clip shorter than three seconds, however short its
 * line is. A clip keeps the time its shot had on the storyboard, everything that is said in it, and everything that
 * somebody saw happen. One that nobody has looked at stays whole. Captions then go where the words are heard.
 */
export function tighten<E extends Edit>(edit: E, { entities, projectId, fps, peaks }: Seen): E {
  const assets = new Map(entities.flatMap((one) => (one.kind === "asset" ? [[one.id, one.data] as const] : [])));
  const takes = new Map(entities.flatMap((one) => (one.kind === "take" && one.data.assetId ? [[one.data.assetId, one.data] as const] : [])));
  // Only where its own sound is heard as dialogue does it say when somebody speaks. Anything else is the room.
  const spokenFiles = new Set(edit.mix.tracks.flatMap(({ role, muted, clips }) => (role === "dialogue" && !muted ? clips.map(({ assetId }) => assetId) : [])));
  const shotIds = entities.flatMap(({ kind, id }) => (kind === "shot" ? [id] : []));
  const planned = new Map(buildFilm(entities, { projectId, takes: Object.fromEntries(shotIds.map((id) => [id, null])) }).shots.map(({ id, frames }) => [id, frames]));
  const shots = shotsOf(edit).map((shot) => {
    const { section } = shot;
    if (section.type !== "clip" || section.hold) return shot;
    const take = takes.get(section.assetId);
    const until = take?.critic?.untilMs;
    const asset = assets.get(section.assetId);
    const plan = planned.get(take?.shotId ?? "");
    if (until === undefined || !asset || plan === undefined) return shot;
    const heard = spokenFiles.has(section.assetId) ? peaks(section.assetId) : undefined;
    const spoken = heard ? spokenIn({ at: 0, in: section.in, frames: section.frames, fps, length: clipFrames(asset, fps), peaks: heard }) : [];
    const last = spoken.at(-1);
    const wanted = Math.max(plan, last === undefined ? 0 : last + 1 + Math.round(AIR * fps), Math.ceil((until * fps) / 1000) - section.in);
    return section.frames - wanted >= WORTH_IT * fps ? { ...shot, section: { ...section, frames: wanted } } : shot;
  });
  const next = putTogether(edit, shots);
  const captions = captionsFromScript(next, entities, fps, peaks);
  return { ...edit, ...next, ...(captions.length > 0 && { captions }) };
}
