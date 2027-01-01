import type { EntityOf } from "../../../web/src/protocol/index.ts";
import { MODELS, type Role } from "../agents/models.ts";
import { page, part } from "../agents/prompts.ts";
import type { Model } from "../agents/types.ts";
import { placed, timecode } from "../crew/timing.ts";
import type { Snapshot } from "../snapshot.ts";
import { describeBrand, describePerson, scriptText } from "../writers/brief.ts";
import { type Caption, captionText } from "./words.ts";

export const SEATS = ["coldViewer", "continuity", "brandAndClaims", "soundOff", "pace"] as const satisfies readonly Role[];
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

/** What he threw out before, and why, so a seat learns what isn't worth his time. */
function dismissals(seat: Seat, now: Snapshot): string {
  const said = now.list("note").filter(({ data }) => data.source === "panel" && data.seat === seat && data.state === "superseded" && data.dismissedWhy && data.dismissedWhy !== REPLACED);
  return part("Findings the director threw out before. Don't bring these back, or others like them", said.map(({ data }) => `- ${data.body.split("\n")[0]} They said: ${data.dismissedWhy}`));
}

export const REPLACED = "A newer screening replaced it.";
