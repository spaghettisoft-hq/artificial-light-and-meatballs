import { readFile } from "node:fs/promises";
import { frozen } from "../../../web/src/cut/first-cut.ts";
import { tighten } from "../../../web/src/cut/tighten.ts";
import { shotsInOrder } from "../../../web/src/production/read.ts";
import { hasFootage } from "../../../web/src/production/standing.ts";
import type { Peaks } from "../../../web/src/media/loudness.ts";
import type { DataOf } from "../../../web/src/protocol/index.ts";
import type { JobContext } from "../job.ts";
import { Reading } from "../reading.ts";
import type { Snapshot } from "../snapshot.ts";
import { paidWith, type Yes } from "./on-the-way.ts";

/**
 * Puts the first cut together: the film as it plays now, with its captions, levels and end card, and without
 * the dead time that comes after a clip is over. Once there is a
 * cut it is his, and the Cut room tells him about newer takes. Nothing that landed is nothing to cut.
 */
export async function firstCut(ctx: JobContext, film: Snapshot, yes: Yes): Promise<string | undefined> {
  const { writes, projectId } = ctx;
  const id = writes.idFor("cut");
  if (!projectId || film.get("cut", id)) return projectId ? id : undefined;
  const now = new Reading(film.all);
  const jobs = paidWith(now, yes);
  const wasTried = new Set(jobs.map(({ data }) => data.input.shotId));
  const landed = jobs.some(({ data }) => film.get("asset", String(data.result?.assetId))?.data.media === "video");
  // Shots that he hasn't sent out yet are still to come. The cut waits for them.
  const isWhole = shotsInOrder(now, projectId).every((shot) => hasFootage(now, shot) || wasTried.has(shot.id));
  if (!landed || !isWhole || film.list("cut").some(({ data }) => data.sections.length > 0)) return undefined;
  const made = frozen(now, projectId, film.film, id);
  if (!made) return undefined;
  const peaks = await peaksIn(ctx, film, made.cut);
  const cut = tighten(made.cut, { entities: film.all, projectId, fps: made.cut.format.fps, peaks: (id) => peaks.get(id) });
  await writes.change("cut", "Put the first cut together", [
    { op: "create", kind: "cut", id, projectId, data: cut },
    { op: "patch", id: projectId, baseRev: film.project.rev, patch: made.project },
  ]);
  return id;
}

/** How loud every sound in a cut is over time. */
async function peaksIn({ files, signal }: JobContext, film: Snapshot, { sections, mix }: DataOf<"cut">): Promise<Map<string, Peaks>> {
  const ids = new Set([...sections.flatMap((section) => (section.type === "clip" ? [section.assetId] : [])), ...mix.tracks.flatMap(({ clips }) => clips.map(({ assetId }) => assetId))]);
  const all = [...ids].map(async (id) => {
    const sha256 = film.get("asset", id)?.data.derived.peaks;
    if (!sha256) return [];
    const { perSecond, values } = JSON.parse(await readFile(await files.download(sha256, "application/json", signal), "utf8")) as { perSecond: number; values: number[] };
    return [[id, { perSecond, values: Uint8Array.from(values) }] as const];
  });
  return new Map((await Promise.all(all)).flat());
}
