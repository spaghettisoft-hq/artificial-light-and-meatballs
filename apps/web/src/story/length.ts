import { formatTimecode } from "../ui/Timecode";

/** A length reads m:ss. It is the timecode without its frames, so the two never tell different times. */
export function formatLength(frames: number, fps: number): string {
  return formatTimecode(frames, fps).replace(/:\d+$/, "");
}

/** Reads "30", "30s", "1:30", "1.5", "2m" or "0:04:12" as frames. Null when it is none of these. */
export function parseLength(text: string, fps: number): number | null {
  const clean = text.trim().toLowerCase();
  const clock = /^(\d+):(\d{1,2})(?::(\d{1,2}))?$/.exec(clean);
  if (clock) {
    const [, minutes, seconds, frames = "0"] = clock;
    return Math.round((Number(minutes) * 60 + Number(seconds)) * fps) + Number(frames);
  }
  const plain = /^(\d+(?:\.\d+)?|\.\d+)\s*(s|sec|secs|seconds?|m|min|mins|minutes?)?$/.exec(clean);
  if (!plain) return null;
  const [, amount, unit = "s"] = plain;
  return Math.round(Number(amount) * (unit.startsWith("m") ? 60 : 1) * fps);
}
