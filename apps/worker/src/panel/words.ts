import * as z from "zod/mini";
import { captionsFor } from "../../../../engines/cut/captions.ts";
import { filmFromCut } from "../../../web/src/film/index.ts";
import type { EntityOf } from "../../../web/src/protocol/index.ts";
import { timecode } from "../crew/timing.ts";
import type { Snapshot } from "../snapshot.ts";

export type Caption = { start: number; speaker?: string; text: string };

/** What a render answers with. A screening that had to make its own film keeps the same, as `film`. */
export const rendered = z.object({ assetId: z.string(), srtAssetId: z.optional(z.string()), vttAssetId: z.optional(z.string()) });
export type Made = z.infer<typeof rendered>;

const madeBy = ({ data }: EntityOf<"job">): Made | undefined => rendered.safeParse(data.type === "render" ? data.result : data.type === "panel" ? data.result?.film : undefined).data;

/**
 * What is said in this render. Its own subtitles say so best. Without them the script does, unless
 * something in it changed since, because then it holds words that nobody hears in this film.
 */
export async function wordsIn(now: Snapshot, cut: EntityOf<"cut">, readFile: (asset: EntityOf<"asset">) => Promise<string>, made?: Made): Promise<Caption[] | undefined> {
  const { renderAssetId, sections } = cut.data;
  // New captions alone make the same film again with other subtitles, so the last one made counts.
  const jobs = now.list("job").sort((a, b) => a.updatedAt.localeCompare(b.updatedAt));
  const film = [...jobs.map(madeBy), made].findLast((one) => one?.assetId === renderAssetId);
  const subtitles = now.get("asset", film?.srtAssetId);
  if (subtitles) return readSubtitles(await readFile(subtitles), cut.data.format.fps);
  const scenes = new Set(sections.map(({ sceneId }) => sceneId));
  const script = [...now.scenes.filter(({ id }) => scenes.has(id)), ...now.list("beat").filter(({ data }) => scenes.has(data.sceneId))];
  const rendered = renderAssetId ? madeAt(renderAssetId) : 0;
  return script.some(({ updatedAt }) => Date.parse(updatedAt) > rendered) ? undefined : fromScript(now, cut);
}

/** The studio's ids start with the time they were made. */
const madeAt = (id: string): number => Number.parseInt(id.replaceAll("-", "").slice(0, 12), 16);

export function readSubtitles(text: string, fps: number): Caption[] {
  return text.split(/\r?\n\r?\n/).flatMap((block) => {
    const [, hours, minutes, seconds, thousandths, said] = /(\d+):(\d\d):(\d\d),(\d{3}) --> [^\n]*\n([\s\S]+)/.exec(block) ?? [];
    if (said === undefined) return [];
    const at = Number(hours) * 3600 + Number(minutes) * 60 + Number(seconds) + Number(thousandths) / 1000;
    return [{ start: Math.round(at * fps), text: said.replace(/\s*\n\s*/g, " ").trim() }];
  });
}

/** The same words a render of this cut would put in its subtitles. */
const fromScript = (now: Snapshot, cut: EntityOf<"cut">): Caption[] =>
  captionsFor(filmFromCut(cut, now.all), now.all).map(({ at, text, speaker }) => ({ start: at, text, ...(speaker && { speaker }) }));

/** A stranger hears voices, not names. */
export function captionText(captions: readonly Caption[], fps: number, { names }: { names: boolean }): string[] {
  return captions.map(({ start, speaker, text }) => `${timecode(start, fps)} ${names && speaker ? `${speaker}: ` : ""}${text}`);
}

/** Reads `m:ss:ff` back into a frame, or undefined when it isn't one. */
export function frameAt(text: string, fps: number): number | undefined {
  const [, minutes, seconds, frames] = /^(\d+):(\d\d):(\d\d)$/.exec(text.trim()) ?? [];
  return frames === undefined ? undefined : (Number(minutes) * 60 + Number(seconds)) * Math.round(fps) + Number(frames);
}
