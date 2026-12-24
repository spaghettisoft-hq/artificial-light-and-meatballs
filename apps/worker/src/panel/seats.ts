import type { DataOf, EntityOf } from "../../../web/src/protocol/index.ts";
import { MODELS, type Role } from "../agents/models.ts";
import { page, part } from "../agents/prompts.ts";
import type { Model } from "../agents/types.ts";
import { placed, timecode } from "../crew/timing.ts";
import { filesIn, type Snapshot } from "../snapshot.ts";
import { describeBrand, describePerson, scriptText } from "../writers/brief.ts";
import { type Caption, captionText } from "./words.ts";

export const SEATS = ["coldViewer", "continuity", "brandAndClaims", "rightsAndLikeness", "soundOff", "pace"] as const satisfies readonly Role[];
export type Seat = (typeof SEATS)[number];

export const isSeat = (name: string): name is Seat => SEATS.some((seat) => seat === name);
export const modelOf = (seat: Seat): Model => MODELS[seat];

export type Screening = { now: Snapshot; cut: EntityOf<"cut">; /** Undefined when nobody knows what was said. */ captions: readonly Caption[] | undefined };

/**
 * What each seat is told besides the pictures. The cold viewer gets nothing about the project, not
 * even its name. Undefined means there is nothing for that seat to check against.
 */
export function papersFor(seat: Seat, { now, cut, captions }: Screening): string | undefined {
  const { fps } = cut.data.format;
  const named = captions ? part("What is said, with rough times", captionText(captions, fps, { names: true })) : part("What is said", "Nobody knows. The script has changed since this was rendered, so don't judge the words.");
  switch (seat) {
    case "coldViewer":
      if (!captions) return "The sound was broken, so you only saw it.";
      return part("What you heard, with rough times", captionText(captions, fps, { names: false })) || "Nobody speaks.";
    case "continuity":
      return page(part("The script", scriptText(now)), part("The people", now.cast.map(describePerson)), named, dismissals(seat, now));
    case "brandAndClaims": {
      const brand = describeBrand(now);
      return brand && page(part("The brand kit", brand), named, dismissals(seat, now));
    }
    case "rightsAndLikeness":
      return page(records(now, cut), named, dismissals(seat, now));
    case "soundOff":
      return page(named, dismissals(seat, now));
    case "pace":
      return page(part("Every shot", shotLengths(cut)), named, dismissals(seat, now));
    default: {
      const _exhaustive: never = seat;
      return _exhaustive;
    }
  }
}

function shotLengths({ data }: EntityOf<"cut">): string[] {
  const { fps } = data.format;
  return placed(data.sections).map(({ section, start, end }) => `${timecode(start, fps)} to ${timecode(end, fps)}, ${((end - start) / fps).toFixed(1)} seconds, ${section.type === "card" ? "a title card" : `a ${section.type}`}`);
}

/** What ALM knows about everything in a cut. A render used inside it brings what it was made from, as an export does. */
function records(now: Snapshot, cut: EntityOf<"cut">): string {
  const cuts = [cut, ...cutsInside(now, cut, new Set([cut.id]))];
  const all = cuts.map((one) => filesOf(now, one, one === cut ? "" : `, inside “${one.data.name}”`));
  const people = new Map(cuts.flatMap(({ data }) => peopleIn(now, data)).map((one) => [one.id, one]));
  return page(
    part("The pictures", all.flatMap(({ pictures }) => pictures)),
    part("The sound", all.flatMap(({ sounds }) => sounds)),
    part("The people", [...people.values()].map(({ data }) => `- ${data.name}: ${LIKENESS[data.likeness]}`)),
  );
}

const heard = ({ mix }: DataOf<"cut">) => mix.tracks.filter(({ muted }) => !muted);

function cutsInside(now: Snapshot, { data }: EntityOf<"cut">, seen: Set<string>): EntityOf<"cut">[] {
  const files = [...data.sections.flatMap(filesIn), ...heard(data).flatMap(({ clips }) => clips.map(({ assetId }) => assetId))];
  return files.flatMap((id) => {
    const source = now.cutBehind(id);
    if (!source || seen.has(source.id)) return [];
    seen.add(source.id);
    return [source, ...cutsInside(now, source, seen)];
  });
}

/** `where` says which cut the times belong to, when it isn't the one on screen. */
function filesOf(now: Snapshot, { data }: EntityOf<"cut">, where: string): { pictures: string[]; sounds: string[] } {
  const time = (frame: number): string => timecode(frame, data.format.fps) + where;
  const file = (id: string): string => {
    const asset = now.get("asset", id)?.data;
    return asset ? `“${asset.name}”, ${asset.media}, ${asset.rights}${asset.rightsNote ? ` (${asset.rightsNote})` : ""}` : "a file ALM has no record of";
  };
  const score = data.mix.scores.find(({ id }) => id === data.mix.activeScoreId);
  return {
    pictures: placed(data.sections).flatMap(({ section, start }) => filesIn(section).map((id) => `- ${time(start)}: ${file(id)}`)),
    sounds: [
      ...heard(data).flatMap(({ role, clips }) => clips.map((clip) => `- ${time(clip.at)}, ${role}: ${file(clip.assetId)}`)),
      ...(score ? [`- The score${where}: “${score.name}”, marked ${score.rights}. Its file is ${file(score.assetId)}. The stricter of the two counts.`] : []),
    ],
  };
}

/** Only who is in this cut. Somebody in a scene that was cut out is nobody's problem. */
function peopleIn(now: Snapshot, { sections }: DataOf<"cut">): EntityOf<"character">[] {
  const scenes = new Set(sections.map(({ sceneId }) => sceneId));
  const beats = now.list("beat").filter(({ data }) => scenes.has(data.sceneId));
  const shots = now.list("shot").filter(({ data }) => scenes.has(data.sceneId));
  const ids = new Set([...beats.map(({ data }) => data.characterId), ...shots.flatMap(({ data }) => data.characterIds)]);
  const files = new Set(sections.flatMap(filesIn));
  return now.list("character").filter(({ id, data }) => ids.has(id) || data.referenceAssetIds.some((file) => files.has(file)));
}

const LIKENESS: Readonly<Record<DataOf<"character">["likeness"], string>> = {
  fictional: "made up", consented: "a real person who agreed", parodyPending: "a parody of a real person that the director hasn't signed off", parodySigned: "a parody that the director signed off", blocked: "blocked",
};

/** What he threw out before, and why, so a seat learns what isn't worth his time. */
function dismissals(seat: Seat, now: Snapshot): string {
  const said = now.list("note").filter(({ data }) => data.source === "panel" && data.seat === seat && data.state === "superseded" && data.dismissedWhy && data.dismissedWhy !== REPLACED);
  return part("Findings the director threw out before. Don't bring these back, or others like them", said.map(({ data }) => `- ${data.body.split("\n")[0]} They said: ${data.dismissedWhy}`));
}

export const REPLACED = "A newer screening replaced it.";
