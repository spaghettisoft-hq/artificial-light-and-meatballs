import { writeFile } from "node:fs/promises";
import { toSrt, toVtt } from "../../../../engines/cut/captions.ts";
import type { JobContext } from "../job.ts";
import { fileName } from "./file-name.ts";
import { placeFor, type Production, store } from "./production.ts";

/** Stores the captions as an SRT and a VTT. A film where nobody speaks has none. */
export async function storeCaptions(ctx: JobContext, production: Production): Promise<{ srt: string; vtt: string } | undefined> {
  const { captions, film } = production;
  if (captions.length === 0) return undefined;
  const save = async (ending: string, text: string, mime: string): Promise<string> => {
    const path = placeFor(ctx, `captions.${ending}`);
    await writeFile(path, text);
    return store(ctx, production, path, { title: "", name: fileName(production, ["captions"], ending), mime, isWordsOnly: true });
  };
  const [srt, vtt] = await Promise.all([
    save("srt", toSrt(captions, film.fps), "application/x-subrip"),
    save("vtt", toVtt(captions, film.fps), "text/vtt"),
  ]);
  return { srt, vtt };
}
