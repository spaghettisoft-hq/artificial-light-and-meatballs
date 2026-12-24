import type { Snapshot } from "../snapshot.ts";

/** How ALM signs what the assistant does. */
export const CREW = "The crew";

/** What each tool looks like to somebody watching. */
const DOING: Readonly<Record<string, string>> = {
  read_project: "Reading the script", read_scene: "Reading the scene", find: "Looking for it", list_notes: "Reading the notes", list_characters: "Checking the cast",
  list_takes: "Looking at the takes", list_cuts: "Looking at the cuts", history: "Checking what changed", edit_script: "Editing the script", add_alternates: "Trying other lines",
  propose_shot: "Planning a shot", start_job: "Starting it", request_spending: "Working out the price", make_cut_version: "Making a new cut", add_note: "Leaving a note",
};

export const doing = (tool: string): string => DOING[tool] ?? "Working on it";

const sentences = new Intl.Segmenter("en", { granularity: "sentence" });

/** The first two sentences. A model that was told to be brief sometimes isn't. A quote is never cut in half. */
export function twoSentences(text: string): string {
  const kept: string[] = [];
  for (const { segment } of sentences.segment(text.replace(/\s+/g, " ").trim())) {
    const last = kept.at(-1);
    if (last !== undefined && last.split("“").length !== last.split("”").length) kept[kept.length - 1] = last + segment;
    else if (kept.length === 2) break;
    else kept.push(segment);
  }
  return kept.join("").trim();
}

/** Whether this is approved work, or something inside it. Approved work is the director's to reopen. */
export function isApproved(now: Snapshot, id: string): boolean {
  const sceneId = now.get("beat", id)?.data.sceneId ?? now.get("shot", id)?.data.sceneId ?? id;
  return now.get("scene", sceneId)?.data.status === "approved";
}
