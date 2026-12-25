import { buildFilm } from "../../web/src/film/build.ts";
import { peopleOf } from "../../web/src/film/index.ts";
import type { Film } from "../../web/src/film/film.ts";
import { kitOf } from "../../web/src/kit/kit-of.ts";
import { type DataOf, type Entity, type EntityOf, type Kind, parseEntities, syncResponse } from "../../web/src/protocol/index.ts";
import type { Http } from "./http.ts";
import { JobError } from "./job.ts";
import { heldTo } from "./providers/local.ts";

/** A project and the shared library as they were at one moment, notes and old jobs too. */
export class Snapshot {
  readonly project: EntityOf<"project">;
  private readonly entities: ReadonlyMap<string, Entity>;

  constructor(projectId: string, entities: readonly Entity[]) {
    const there = entities.filter(({ deleted }) => !deleted);
    const project = there.find((one): one is EntityOf<"project"> & Entity => one.kind === "project" && one.id === projectId);
    if (!project) throw new JobError("That project isn't in ALM any more.");
    const all = <K extends Kind>(kind: K) => there.filter((one): one is EntityOf<K> & Entity => one.kind === kind);
    const people = new Set(peopleOf(all("character"), project, { takes: all("take"), beats: all("beat"), shots: all("shot") }).map(({ id }) => id));
    this.entities = new Map(there.filter(({ kind, id }) => kind !== "character" || people.has(id)).map((entity) => [entity.id, entity]));
    this.project = project;
  }

  static async read(http: Http, projectId: string | null, signal?: AbortSignal): Promise<Snapshot> {
    if (projectId === null) throw new JobError("Open a project first.");
    const [own, shared] = await Promise.all(
      [`scope=project&project=${encodeURIComponent(projectId)}`, "scope=studio"].map((scope) => http.json(syncResponse, `/api/sync?${scope}`, { signal })),
    );
    return new Snapshot(projectId, parseEntities([...(shared?.entities ?? []), ...(own?.entities ?? [])]).filter((one) => belongs(one, projectId)));
  }

  get all(): Entity[] {
    return [...this.entities.values()];
  }

  get<K extends Kind>(kind: K, id: string | undefined): EntityOf<K> | undefined {
    const found = id === undefined ? undefined : this.entities.get(id);
    // `kind` was just compared, which is the pairing the union describes.
    return found?.kind === kind ? (found as EntityOf<K>) : undefined;
  }

  list<K extends Kind>(kind: K): EntityOf<K>[] {
    return this.all.filter((one): one is EntityOf<K> & Entity => one.kind === kind);
  }

  has(id: string): boolean {
    return this.entities.has(id);
  }

  /** Whether a worker already started this job and went down. */
  isSecondTry(jobId: string): boolean {
    return (this.get("job", jobId)?.data.attempt ?? 1) > 1;
  }

  /** The same live film the director plays with Space. */
  get film(): Film {
    return buildFilm(this.all, { projectId: this.project.id });
  }

  get scenes(): EntityOf<"scene">[] {
    return this.list("scene").sort(byOrder);
  }

  beatsOf(sceneId: string): EntityOf<"beat">[] {
    return this.list("beat").filter(({ data }) => data.sceneId === sceneId).sort(byOrder);
  }

  /**
   * Everyone in this project: its own people, those already in its script, those he gave a role, and those
   * the idea names. Someone whose likeness is blocked is nobody's business but ALM's.
   */
  get cast(): EntityOf<"character">[] {
    const used = new Set([...this.list("beat").map(({ data }) => data.characterId), ...this.list("shot").flatMap(({ data }) => data.characterIds), ...(this.project.data.casting ?? []).map(({ characterId }) => characterId)]);
    const isHere = (one: EntityOf<"character">): boolean => one.projectId !== null || used.has(one.id) || this.isInIdea(one.data.name);
    return this.list("character").filter((one) => one.data.likeness !== "blocked" && isHere(one));
  }

  /**
   * Those of the studio who can play somebody in this film, such as its news anchor for "the host": the cast of its
   * workspace or campaign, and whoever is in nobody's. Only invented ones: nobody real is cast without the director.
   */
  get players(): EntityOf<"character">[] {
    const kit = kitOf(this, this.project.data);
    if (!kit.brand) return [];
    const here = new Set(this.cast.map(({ id }) => id));
    const own = new Set(kit.castIds);
    const taken = new Set([...this.list("brand"), ...this.list("campaign")].flatMap(({ data }) => data.castIds ?? []));
    return this.list("character").filter(({ id, projectId, data }) => projectId === null && data.likeness === "fictional" && data.name.trim() !== "" && !here.has(id) && (own.has(id) || !taken.has(id)));
  }

  /** Where this film can be: its own places, those of its kit, and those of the studio that it is in already or that the idea names. */
  get places(): EntityOf<"set">[] {
    const used = new Set([...this.list("scene").map(({ data }) => data.setId), ...kitOf(this, this.project.data).placeIds]);
    return this.list("set").filter(({ id, projectId, data }) => data.category === "location" && data.name.trim() !== "" && (projectId !== null || used.has(id) || this.isInIdea(data.name)));
  }

  private isInIdea(name: string): boolean {
    return ` ${(this.project.data.idea ?? "").toLowerCase().replace(/[^\p{L}\p{N}]+/gu, " ")} `.includes(` ${name.toLowerCase()} `);
  }

  /**
   * Whether an outside model may look at this file. A personal clip never leaves, with or without its
   * sound. A render can hide one, so a render is only as free as every file in the cut it shows.
   */
  mayShow(asset: EntityOf<"asset"> | undefined, seen: readonly string[] = []): asset is EntityOf<"asset"> {
    if (!asset || !isShareable(asset.data)) return false;
    if (asset.data.origin !== "render") return true;
    const source = this.cutBehind(asset.id);
    if (!source || seen.includes(source.id) || source.data.sections.length === 0) return false;
    return source.data.sections.every((section) => this.mayShowSection(section, [...seen, source.id]));
  }

  /** The cut that a render shows. */
  cutBehind(assetId: string): EntityOf<"cut"> | undefined {
    return this.list("cut").find(({ data }) => data.renderAssetId === assetId);
  }

  mayShowSection(section: Section, seen: readonly string[] = []): boolean {
    return filesIn(section).every((id) => this.mayShow(this.get("asset", id), seen));
  }
}

type Section = DataOf<"cut">["sections"][number];

/** The files a section shows. A card may have a plain color behind it. */
export function filesIn(section: Section): string[] {
  if (section.type !== "card") return [section.assetId];
  return section.background && !section.background.startsWith("#") ? [section.background] : [];
}

/** What the file says about itself. For a render that isn't the whole story. One of the `private` workspace is only for a job that stays here. */
export const isShareable = (data: DataOf<"asset">): boolean => data.rights !== "blocked" && !data.silentOnly && (data.workspace !== "private" || heldTo() !== undefined);
const belongs = (one: Entity, projectId: string): boolean => one.projectId === null ? one.kind !== "project" || one.id === projectId : one.projectId === projectId;
const byOrder = (a: { id: string; data: { order: string } }, b: { id: string; data: { order: string } }): number =>
  a.data.order < b.data.order ? -1 : a.data.order > b.data.order ? 1 : a.id < b.id ? -1 : 1;
