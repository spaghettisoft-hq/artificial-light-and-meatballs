import { drawingOf, isForDrawing, isOldDrawing } from "../../../web/src/production/drawing.ts";
import { takesOf } from "../../../web/src/production/read.ts";
import type { Entity, EntityOf, Kind } from "../../../web/src/protocol/index.ts";
import type { ScreenMap } from "../../../web/src/protocol/splicey.ts";
import { beatsOf, scenesOf, shotsOf, timesOf } from "../../../web/src/story/read.ts";
import type { Http } from "../http.ts";
import { Library } from "../library.ts";
import { Reading } from "../reading.ts";
import { filesIn, isShareable } from "../snapshot.ts";
import { Names } from "./names.ts";

const MOST_FOUND = 40;
/** What only tells how something was made. It is long, and nobody needs it to talk about the thing. */
const UNTOLD = new Set(["recipe", "recipes", "sha256", "derived", "emptyFrom", "seenAt", "bytes", "workspace"]);

/** What Splicey knows of the studio: everything in it, and in each film he has had to do with. */
export class Studio {
  readonly names: Names;
  private readonly library: Library;
  private readonly films = new Set<string>();
  /** The newest version of each thing that he has seen. A change he makes is made on that one. */
  private readonly seen = new Map<string, number>();
  private entities: readonly Entity[] = [];
  /** The films and the kits of the `private` workspace. He is a model outside, so for him there are none. */
  private hidden: ReadonlySet<string> = new Set();

  constructor(http: Http) {
    this.library = new Library(http, true);
    this.names = new Names((id) => this.library.known(id)?.kind);
  }

  /** Everything as it is now. `projectId` is a film to know from here on. */
  async refresh(signal: AbortSignal, projectId?: string): Promise<void> {
    const isNew = projectId !== undefined && !this.films.has(projectId);
    this.take(await this.library.everything(projectId ? new Set([...this.films, projectId]) : this.films, signal));
    // A name that means no film ends up here too. It is known only once it was read, or nothing could be read after it.
    if (projectId) this.films.add(projectId);
    if (isNew) this.number(projectId);
  }

  /** The same for every film that isn't put away. */
  async refreshAll(signal: AbortSignal): Promise<void> {
    const films = this.entities.flatMap((one) => (one.kind === "project" && !one.data.archived && !this.films.has(one.id) ? [one.id] : []));
    if (films.length === 0) return;
    this.take(await this.library.everything(new Set([...this.films, ...films]), signal));
    for (const id of films) this.films.add(id);
    for (const id of films) this.number(id);
  }

  /** The scenes of a film, and their lines, by where they are in it. Whoever says "scene 5" then means `scene5`. */
  private number(projectId: string): void {
    const now = this.film(projectId);
    let line = 0;
    scenesOf(now, projectId).forEach((scene, index) => {
      this.names.of(scene.id, index + 1);
      for (const beat of beatsOf(now, scene)) this.names.of(beat.id, ++line);
    });
  }

  get(id: string): Entity | undefined {
    const one = this.library.known(id);
    return one && !this.isHidden(one) ? one : undefined;
  }

  private take(all: readonly Entity[]): void {
    const kits = new Set(all.flatMap((one) => (one.kind === "brand" && one.data.workspace === "private" ? [one.id] : [])));
    for (const one of all) if (one.kind === "brand" && kits.has(one.data.productId ?? "")) kits.add(one.id);
    for (const one of all) if (one.kind === "campaign" && kits.has(one.data.productId)) kits.add(one.id);
    const films = all.flatMap((one) => (one.kind === "project" && (one.data.workspace === "private" || [one.data.brandId, one.data.productId, one.data.campaignId].some((id) => id !== undefined && kits.has(id))) ? [one.id] : []));
    this.hidden = new Set([...kits, ...films]);
    this.entities = all.filter((one) => !this.isHidden(one));
  }

  private isHidden(one: Entity): boolean {
    return this.hidden.has(one.id) || this.hidden.has(one.projectId ?? "") || (one.kind === "asset" && one.data.workspace === "private");
  }

  /** This job was begun before, and nobody heard how it ended. */
  isSecondTry(jobId: string): boolean {
    const job = this.get(jobId);
    return job?.kind === "job" && job.data.attempt > 1;
  }

  /** The film as the page's own code reads it. */
  film(projectId: string): Reading {
    return new Reading(this.entities.filter((one) => one.projectId === null || one.projectId === projectId));
  }

  /**
   * Whether a picture may be looked at by a model. Nothing blocked goes out, however it got there, and no clip whose
   * sound is private. A cut shows whatever is in it, so its film has to be known by now.
   */
  mayShow({ id, data }: EntityOf<"asset">, seen: readonly string[] = []): boolean {
    if (seen.includes(id)) return true;
    if (!isShareable(data)) return false;
    const next = [...seen, id];
    const isFree = (other: string): boolean => {
      const one = this.get(other);
      return one?.kind === "character" ? one.data.likeness !== "blocked" : one?.kind !== "asset" || this.mayShow(one, next);
    };
    if (!(data.madeFrom ?? []).every(isFree)) return false;
    const inCuts = data.origin === "render" ? this.entities.flatMap((one) => (one.kind === "cut" && one.data.renderAssetId === id ? one.data.sections.flatMap(filesIn) : [])) : [];
    // Nobody knows what is in this one.
    if (data.origin === "render" && inCuts.length === 0 && !data.madeFrom?.length) return false;
    return inCuts.every(isFree) && !this.entities.some((one) => {
      if (one.kind === "character") return one.data.likeness === "blocked" && picturesOf(one).includes(id);
      if (one.kind !== "take" || one.data.assetId !== id) return false;
      const shot = this.get(one.data.shotId);
      return [...(shot?.kind === "shot" ? shot.data.characterIds : []), ...one.data.recipe.referenceAssetIds].some((other) => !isFree(other));
    });
  }

  /** He has read it as it is now. */
  saw(id: string): void {
    const rev = this.get(id)?.rev;
    if (rev !== undefined) this.seen.set(id, rev);
  }

  /**
   * He was shown what is on the director's screen. Only a line stands there with all of its words, unless it is long. Of a
   * scene, a shot or a person it has the name, and he could write over what he never read.
   */
  sawOn({ things }: ScreenMap): void {
    for (const { is, id, rev, label = "…" } of things) if (is === "line" && id !== undefined && rev !== undefined && !label.includes("…")) this.seen.set(id, rev);
  }

  revSeen = (id: string): number | undefined => this.seen.get(id);

  find({ words = "", kind, projectId }: { words?: string | undefined; kind?: Kind | undefined; projectId?: string | undefined }): string {
    const wanted = words.toLowerCase().split(/\s+/).filter(Boolean);
    const found = this.entities.filter((one) => (!kind || one.kind === kind) && (!projectId || one.projectId === projectId) && (kind || wanted.length === 0 || one.kind !== "job") && wanted.every((word) => haystack(one).includes(word)));
    // A picture of somebody has their name too, and whoever looks for them means the person.
    const sorted = kind === "job" ? found.filter(({ data }) => (data as { type?: string }).type !== "derive").toSorted((a, b) => (a.id < b.id ? 1 : -1)) : kind ? found : found.toSorted((a, b) => rankOf(a) - rankOf(b));
    if (sorted.length === 0) return "Nothing found.";
    return [`${sorted.length} found${sorted.length > MOST_FOUND ? `, the first ${MOST_FOUND}` : ""}`, ...sorted.slice(0, MOST_FOUND).map((one) => this.brief(one))].join("\n");
  }

  private brief(one: Entity): string {
    const more = one.kind === "character" ? one.data.description.slice(0, 120) : one.kind === "beat" ? one.data.speaker : one.kind === "scene" ? `${one.data.status} · ${one.data.action.slice(0, 100)}` : one.kind === "asset" ? one.data.media : one.kind === "job" ? `${one.data.status}${one.data.error ? `: ${one.data.error}` : ""}` : "";
    return [`${one.kind} ${this.names.of(one.id)}`, titleOf(one).slice(0, 80), more, one.projectId && one.kind !== "scene" && one.kind !== "beat" ? `in ${this.names.of(one.projectId)}` : ""].filter(Boolean).join(" · ");
  }

  /** Everything about one thing, and what belongs to it. */
  read(id: string): string {
    const one = this.get(id);
    if (!one) return `${this.names.of(id)}: there is nothing with this name.`;
    this.saw(id);
    const facts = `${one.kind} ${this.names.of(id)}\n${JSON.stringify(one.data, (key, value: unknown) => (UNTOLD.has(key) ? undefined : value))}`;
    const more = one.kind === "project" ? this.inFilm(one) : one.kind === "scene" ? this.inScene(one) : one.kind === "character" ? this.ofPerson(one) : one.kind === "shot" ? this.takes(one) : [];
    return this.names.short([facts, ...more].join("\n"));
  }

  private inFilm({ id }: EntityOf<"project">): string[] {
    const now = this.film(id);
    const times = timesOf(now, id);
    const { fps } = now.get("project", id)?.data ?? { fps: 24 };
    const scenes = scenesOf(now, id).map((scene, index) => {
      this.saw(scene.id);
      const { title, status, action } = scene.data;
      const cameras = shotsOf(now, scene).map((shot) => `${shot.id}: ${shot.data.camera || "no camera yet"}`).join("; ");
      return [`${index + 1}. scene ${scene.id}`, `“${title}”`, status, seconds(times.scenes.get(scene.id)?.frames, fps), action || "(only words on screen)", cameras && `shots ${cameras}`].filter(Boolean).join(" · ");
    });
    const places = now.list("set", id).map((place) => {
      this.saw(place.id);
      return `place ${place.id} · ${place.data.name} · seating: ${place.data.seating || "nobody said"}`;
    });
    return ["Scenes:", ...scenes, "Places:", ...places, `Waits for the director: ${this.waits(now, id).join("; ") || "nothing"}`];
  }

  private inScene(scene: EntityOf<"scene">): string[] {
    if (!scene.projectId) return [];
    const now = this.film(scene.projectId);
    const times = timesOf(now, scene.projectId);
    const { fps } = now.get("project", scene.projectId)?.data ?? { fps: 24 };
    const lines = beatsOf(now, scene).map((beat) => {
      this.saw(beat.id);
      const { speaker, line, action } = beat.data;
      return [`line ${beat.id}`, seconds(times.beats.get(beat.id)?.frames, fps), `${speaker ? `${speaker}: ` : ""}${line ? `“${line}”` : ""}${action ? ` (${action})` : ""}`].filter(Boolean).join(" · ");
    });
    const shots = shotsOf(now, scene).flatMap((shot) => {
      this.saw(shot.id);
      return [`shot ${shot.id} · camera “${shot.data.camera}” · in it: ${shot.data.characterIds.join(", ") || "nobody"}`, ...this.takes(shot)];
    });
    return ["Lines:", ...lines, "Shots:", ...shots];
  }

  private takes(shot: EntityOf<"shot">): string[] {
    const now = this.film(shot.projectId ?? "");
    const all = takesOf(now, shot).map(({ id, data }) => `take ${id} · ${data.number} · ${isForDrawing(data) ? "drawing" : "clip"} · ${data.status}${data.assetId ? ` · picture ${data.assetId}` : ""}${data.reason ? ` · ${data.reason}` : ""}`);
    return all.length > 0 ? all : ["No take yet."];
  }

  private ofPerson({ id }: EntityOf<"character">): string[] {
    const films = new Set(this.entities.flatMap((one) => (one.kind === "shot" && one.data.characterIds.includes(id) && one.projectId ? [one.projectId] : [])));
    return films.size > 0 ? [`In these films: ${[...films].map((film) => `${film} “${titleOf(this.get(film))}”`).join(", ")}`] : [];
  }

  /** What only the director can say yes to, and what isn't there yet. */
  private waits(now: Reading, projectId: string): string[] {
    const scenes = scenesOf(now, projectId);
    const open = scenes.filter(({ data }) => data.status !== "approved").length;
    const old = scenes.flatMap((scene, index) => {
      const shown = drawingOf(now, scene);
      return shown && isOldDrawing(now, shown.shot, shown.take) ? [index + 1] : [];
    });
    const shots = scenes.flatMap((scene) => shotsOf(now, scene));
    const people = [...new Set(shots.flatMap(({ data }) => data.characterIds))].flatMap((id) => {
      const { name, sheet = [], stage } = now.get("character", id)?.data ?? {};
      if (stage === "mockup") return [`${name} is new and needs a Go`];
      const fresh = sheet.filter((place) => place.candidateIds.length > 0 && !place.assetId);
      return fresh.length > 0 ? [`${name} has ${fresh.length} new ${fresh.length === 1 ? "picture" : "pictures"} on their page${fresh.some(({ place }) => place === "front") ? ", their front too" : ""}`] : [];
    });
    const bare = shots.filter((shot) => !takesOf(now, shot).some(({ data }) => data.assetId && !isForDrawing(data))).length;
    const asked = now.list("approval", projectId).filter(({ data }) => data.status === "requested").length;
    return [
      open > 0 && `a yes to ${open} of ${scenes.length} scenes`, old.length > 0 && `scene ${old.join(", ")} was drawn before it changed`, ...people,
      asked > 0 && `${asked} ${asked === 1 ? "request" : "requests"} to spend`, bare > 0 && `${bare} of ${shots.length} shots have no clip yet`, now.list("cut", projectId).length === 0 && "there is no cut yet",
    ].filter((one) => typeof one === "string");
  }

  /** How long these scenes and their film run now, after something in them changed. */
  lengths(projectId: string, sceneIds: Iterable<string>): string {
    const now = this.film(projectId);
    const times = timesOf(now, projectId);
    const { fps = 24 } = now.get("project", projectId)?.data ?? {};
    const each = [...new Set(sceneIds)].flatMap((id) => (times.scenes.has(id) ? [`${this.names.of(id)} runs ${seconds(times.scenes.get(id)?.frames, fps)} now`] : []));
    const total = scenesOf(now, projectId).reduce((sum, { id }) => sum + (times.scenes.get(id)?.frames ?? 0), 0);
    return each.length > 0 ? `${each.join(", ")}, and the film ${clock(total / fps)}.` : "";
  }
}

const picturesOf = ({ data }: EntityOf<"character">): string[] => [
  ...data.referenceAssetIds, ...(data.mockups ?? []).map(({ assetId }) => assetId), ...[data, ...(data.looks ?? [])].flatMap(({ sheet = [] }) => sheet).flatMap(({ assetId, candidateIds }) => [...(assetId ? [assetId] : []), ...candidateIds]),
];
const clock = (all: number): string => `${Math.floor(all / 60)}:${String(Math.round(all % 60)).padStart(2, "0")}`;
const seconds = (frames: number | undefined, fps: number): string => (frames === undefined ? "" : `${(frames / fps).toFixed(1)} s`);

export function titleOf(one: Entity | undefined): string {
  const { title, name, line, action, body, type } = (one?.data ?? {}) as Record<string, unknown>;
  return [title, name, line, action, body, type, one?.kind].find((each): each is string => typeof each === "string" && each !== "") ?? "";
}

function haystack(one: Entity): string {
  const { description, line, action, tags, status, speaker } = one.data as Record<string, unknown>;
  return [titleOf(one), description, line, action, tags, status, speaker].flat().filter((each) => typeof each === "string").join(" ").toLowerCase();
}

const FIRST: readonly Kind[] = ["project", "character", "set", "scene", "beat", "cut", "brand", "campaign"];
const rankOf = ({ kind }: Entity): number => (FIRST.includes(kind) ? FIRST.indexOf(kind) : FIRST.length);
