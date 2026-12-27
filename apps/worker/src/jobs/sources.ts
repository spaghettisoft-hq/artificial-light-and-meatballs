import { whatForbids } from "../../../../engines/audio/consent.ts";
import { type DataOf, type EntityOf, type PatchOf, strictest } from "../../../web/src/protocol/index.ts";
import { type JobContext, JobError } from "../job.ts";

type Asset = DataOf<"asset">;
type Film = EntityOf<"project"> | undefined;
/** A file that a job makes sound with, and everything it was made from. */
export type Source = { asset: Asset; behind: readonly Asset[] };
/** Those of a job, by id. */
export type Sources = ReadonlyMap<string, Source>;

/** The film that a job is for, or nothing when it is for none. */
export async function filmOf({ library, projectId, signal }: JobContext): Promise<Film> {
  const film = projectId ? await library.find("project", projectId, null, signal) : undefined;
  if (projectId && !film) throw new JobError("That project isn't in ALM any more.");
  return film;
}

/**
 * A file of this film or of the studio that a job may take the picture or the sound of, as everybody has it at this moment. What it was
 * made from is held to the same rules, however far back. The server asked all of this already, and somebody may have changed their mind.
 */
export async function sourceOf({ library, projectId, signal }: JobContext, id: string, takes: "picture" | "sound", film: Film): Promise<Source> {
  const found = await library.find("asset", id, null, signal);
  if (!found || (found.projectId !== null && found.projectId !== projectId)) throw new JobError("A file in this isn't in this film any more. Pick another one.");
  const { data: asset } = found;
  if (takes === "picture" && asset.media !== "video") throw new JobError(`${asset.name} isn't a clip.`);
  if (asset.media !== "video" && asset.media !== "audio") throw new JobError(`${asset.name} has no sound in it.`);
  const source = { asset, behind: await library.behind(found, projectId, signal) };
  for (const one of allOf(source)) {
    const problem = whatForbids(one, film?.data.workspace);
    if (problem) throw new JobError(problem);
  }
  return source;
}

const allOf = ({ asset, behind }: Source): Asset[] => [asset, ...behind];
export const showsSomebody = (source: Source): boolean => allOf(source).some(({ photoOfPerson }) => photoOfPerson === true);

/** What holds for a file that is made from all of these: no more rights than the least of anything in it, and whoever is in it stays known. */
export function rulesOf(sources: Sources, film: Film): Pick<Asset, "workspace" | "rights"> & { madeFrom: string[]; hasPhoto: boolean } {
  const all = [...sources.values()];
  const every = all.flatMap(allOf);
  return {
    workspace: every.some(({ workspace }) => workspace === "private") ? "private" : (film?.data.workspace ?? "studio"),
    rights: strictest(every.map(({ rights }) => rights)),
    madeFrom: [...sources.keys()],
    hasPhoto: all.some(showsSomebody),
  };
}

/** The same bytes may have been here before with fewer rules on them. This puts these on, and never takes one off. */
export const heldTo = (now: Asset, { rights, hasPhoto }: { rights: Asset["rights"]; hasPhoto: boolean }): PatchOf<"asset"> => ({
  ...(strictest([now.rights, rights]) !== now.rights && { rights }),
  ...(hasPhoto && !now.photoOfPerson && { photoOfPerson: true }),
});
