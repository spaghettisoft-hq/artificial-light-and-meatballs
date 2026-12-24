import { join } from "node:path";
import { ffmpeg } from "../../../../engines/tool.ts";
import type { JobContext } from "../job.ts";
import type { Snapshot } from "../snapshot.ts";

const MOST = 4;

/** The pictures the director attached to borrow from, sized for a model. A clip is shown by one frame. */
export async function referencePictures({ files, folder, signal }: Pick<JobContext, "files" | "folder" | "signal">, now: Snapshot): Promise<string[]> {
  const pictures = now.list("reference").flatMap(({ data }) => {
    const asset = now.get("asset", data.assetId);
    if (!now.mayShow(asset)) return [];
    const { derived, media, sha256, mime } = asset.data;
    if (derived.poster) return [{ sha: derived.poster, mime: "image/jpeg" }];
    // He attached it a moment ago, and its small copy isn't made yet.
    return media === "image" ? [{ sha: sha256, mime }] : [];
  });
  return Promise.all(
    pictures.slice(0, MOST).map(async ({ sha, mime }, index) => {
      const source = await files.download(sha, mime, signal);
      const picture = join(folder, `reference-${index}.jpg`);
      await ffmpeg(["-i", source, "-vf", "scale='min(1024,iw)':-2", "-frames:v", "1", picture], { signal });
      return picture;
    }),
  );
}
