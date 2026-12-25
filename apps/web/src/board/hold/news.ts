import { vendorName } from "../../protocol/providers";
import type { Editor, Hold, Seat } from "./model";

/** What a writer does, in words. How far it is changes all the time, and is said beside it. */
export function doesNow({ state }: Seat, isStopped: boolean): string {
  if (isStopped && ["waiting", "reading", "writing"].includes(state)) return "Stopped";
  return { waiting: "Waiting for a turn", reading: "Reading the idea", writing: "Writing", done: "Done", failed: "Can’t write" }[state];
}

/** What the editor does, in words. Somebody else may cut the script into scenes, so that has no name on it. */
export function editorDoes({ vendor, words, version }: Editor, seats: readonly Seat[], isStopped: boolean): string {
  if (!version) return words;
  // The job says so itself a moment later, and until then its words are from the step before.
  if (version.isDone) return isStopped ? "Stopped" : cuts(version);
  const { length } = version.parts;
  const reading = seats.length === 1 ? "reading the take" : "reading the takes";
  const doing = length === 0 ? reading : version.of ? `part ${Math.min(length + 1, version.of)} of ${version.of}` : `part ${length + 1}`;
  const does = isStopped ? "stopped" : doing;
  return vendor ? `${vendorName(vendor)}, ${does}` : `${does.slice(0, 1).toUpperCase()}${does.slice(1)}`;
}

function cuts({ scenes, lines }: NonNullable<Editor["version"]>): string {
  if (scenes.length === 0) return "Cutting it into scenes";
  const sure = scenes.filter(({ again }) => !again).length;
  if (sure < scenes.length) return sure === 0 ? "Going over the scenes once more" : `Going over scene ${sure + 1}`;
  const isAll = new Set(scenes.flatMap((scene) => scene.lines)).size >= lines.length;
  return isAll ? `${scenes.length} ${scenes.length === 1 ? "scene" : "scenes"}` : `Cutting scene ${scenes.length + 1}`;
}

/** Somebody new is taking shape, and otherwise that he doesn't have to stay for any of this. */
export function footWords({ state, why, sketched = [] }: Hold): string {
  if (state === "waiting" && why) return why;
  if (sketched.length === 0) return "You can leave. It goes on by itself.";
  return `${new Intl.ListFormat("en-GB").format(sketched)} ${sketched.length === 1 ? "is" : "are"} new and being sketched now.`;
}

/** What changed, for somebody who can't see it. Not every line. */
export function newsOf(before: Hold, now: Hold): string {
  if (now.state !== before.state && now.state !== "going") return now.why ?? "Stopped.";
  const seats = now.seats.flatMap((seat) => {
    const old = before.seats.find(({ vendor }) => vendor === seat.vendor);
    return old?.state === seat.state ? [] : `${vendorName(seat.vendor)}: ${doesNow(seat, false)}.${seat.why && seat.state === "failed" ? ` ${seat.why}` : ""}`;
  });
  return [...seats, ...(now.editor && now.editor.words !== before.editor?.words ? [`${now.editor.words}.`] : [])].join(" ");
}
