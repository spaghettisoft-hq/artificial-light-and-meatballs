import type { Snapshot } from "../snapshot.ts";

/** The whole script with the ids and revs `edit_script` wants, so the agent can start at once. */
export function scriptWithIds(now: Snapshot): string {
  if (now.scenes.length === 0) return "There is no script yet.";
  return now.scenes
    .map((scene, index) => {
      const { title, status, action, sound } = scene.data;
      const beats = now.beatsOf(scene.id).map(({ id, rev, data }) => {
        const length = data.advance.type === "frames" ? ` ${data.advance.frames}f` : "";
        const gap = data.gapFrames > 0 ? ` after ${data.gapFrames}f of silence` : "";
        return `- ${data.speaker ? `${data.speaker}: ` : ""}${data.line || "(silent)"}${data.action ? ` (${data.action})` : ""}${length}${gap} beat=${id} rev=${rev}`;
      });
      return [`${index + 1}. ${title || "Untitled"} [${status}] scene=${scene.id} rev=${scene.rev}`, action && `Action: ${action}`, sound && `Sound: ${sound}`, ...beats].filter(Boolean).join("\n");
    })
    .join("\n\n");
}
