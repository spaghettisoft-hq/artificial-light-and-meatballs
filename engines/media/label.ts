import { copyFile } from "node:fs/promises";
import { join } from "node:path";
import { shipped } from "../shipped.ts";

/** The app's own typeface for numbers, so a label looks the same on every system. */
const MONO = shipped("fonts/JetBrainsMono-Regular.ttf", new URL("../fonts/JetBrainsMono-Regular.ttf", import.meta.url));
const NAME = "mono.ttf";

/**
 * Puts the typeface for labels in `folder` and returns its bare name for `drawtext=fontfile=`. FFmpeg has to run with
 * `cwd: folder`. A whole path would need its colon escaped on Windows, once for each layer that reads the filter.
 */
export async function bringLabelFont(folder: string): Promise<string> {
  await copyFile(MONO, join(folder, NAME));
  return NAME;
}
