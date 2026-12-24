import { posterOf } from "../../media";
import type { Kind } from "../../ui/is";
import { LIKENESS } from "../../cast/likeness-words";
import { type Place, nameOf, picturesIn } from "../../cast/sheet";
import { productAt } from "../../products/products";
import { drawingOf, isOldDrawing, waitsFor } from "../../production/drawing";
import { shotName, shotTitle, takeInFilm } from "../../production/read";
import { drawingNews } from "../../production/stills";
import { standingOf } from "../../production/standing";
import type { Store } from "../../store";
import { formatLength } from "../../story/length";
import { type Scene, scenesOf, shotsOf, type Span, timesOf } from "../../story/read";
import type { Thing } from "../../protocol/splicey";

/** What an element says it is. */
export type Tag = { kind: Kind; id: string; part: string };
/** `short` is what it is called on the map. */
export type Facts = { short: string } & Pick<Thing, "is" | "assetId" | "label" | "state" | "time">;

const MOST = 400;
/** On one line, and not the whole of a very long text. He can read that himself. */
export const brief = (text: string, most = MOST): string => {
  const line = text.replace(/\s+/g, " ").trim();
  return line.length > most ? `${line.slice(0, most - 1).trimEnd()}…` : line;
};
export const slug = (text: string): string => text.toLowerCase().normalize("NFKD").replace(/[^a-z0-9]+/g, "-").replace(/^-|-$/g, "").slice(0, 28).replace(/-$/, "");
const list = (...parts: (string | false | null | undefined)[]): string => parts.filter(Boolean).join(", ");
/** Without what isn't there. */
const facts = ({ short, is, ...rest }: { short: string; is: string } & { [K in "assetId" | "label" | "state"]?: string | false | undefined } & { time?: Thing["time"] | undefined }): Facts =>
  ({ short, is, ...Object.fromEntries(Object.entries(rest).filter(([, value]) => value)) });

export const secondsAt = (frames: number, fps: number): number => Math.round((frames / fps) * 10) / 10;
const timeOf = (span: Span | undefined, fps: number) => span && { from: secondsAt(span.at, fps), to: secondsAt(span.at + span.frames, fps) };
const fpsOf = (store: Store, projectId: string | null): number => store.get("project", projectId)?.data.fps ?? 24;
export const numberOf = (store: Store, { id, projectId }: Scene): number => scenesOf(store, projectId ?? "").findIndex((each) => each.id === id) + 1;

type Describe = (store: Store, id: string, part: string) => Facts | undefined;

const DESCRIBE: Partial<Record<Kind, Describe>> = {
  scene: (store, id) => {
    const scene = store.get("scene", id);
    if (!scene?.projectId) return undefined;
    const number = numberOf(store, scene);
    const time = timeOf(timesOf(store, scene.projectId).scenes.get(id), fpsOf(store, scene.projectId));
    return facts({ short: `scene${number}`, is: "scene", label: `${number} of ${scenesOf(store, scene.projectId).length}: ${scene.data.title || "without a title"}`, state: scene.data.status, time });
  },
  line: (store, id) => {
    const beat = store.get("beat", id);
    if (!beat?.projectId) return undefined;
    const { beats } = timesOf(store, beat.projectId);
    const { speaker, characterId, line, action, voiceAssetId } = beat.data;
    const who = store.get("character", characterId)?.data.name ?? speaker;
    const label = [line && `${who ? `${who}: ` : ""}“${brief(line)}”`, action && `(${brief(action)})`].filter(Boolean).join(" ");
    return facts({ short: `line${[...beats.keys()].indexOf(id) + 1 || ""}`, is: "line", label: label || "empty", state: voiceAssetId && "recorded", time: timeOf(beats.get(id), fpsOf(store, beat.projectId)) });
  },
  shot: (store, id) => {
    const shot = store.get("shot", id);
    if (!shot) return undefined;
    const standing = standingOf(store, shot);
    const inFilm = takeInFilm(store, shot);
    const media = store.get("asset", inFilm?.data.assetId)?.data.media;
    const people = shot.data.characterIds.flatMap((each) => store.get("character", each)?.data.name ?? []);
    const state = { idle: media === "video" ? "has a clip" : media ? "only a drawing so far, no clip" : "nothing made yet", running: "a take is being made", failed: "the last take failed", unknown: "nobody knows whether the last take was charged" }[standing.type];
    return facts({ short: `shot${shotName(store, shot)}`, is: "shot", label: list(`${shotName(store, shot)}: ${brief(shotTitle(store, shot), 80)}`, people.length > 0 && `with ${people.join(" and ")}`, shot.data.camera && brief(shot.data.camera, 120)), state, assetId: inFilm?.data.assetId });
  },
  take: (store, id) => {
    const take = store.get("take", id);
    if (!take) return undefined;
    const { number, status, reason, assetId } = take.data;
    const shot = store.get("shot", take.data.shotId);
    const state = status === "rejected" ? `turned down${reason ? `: ${brief(reason, 160)}` : ""}` : shot && takeInFilm(store, shot)?.id === id ? "in the film" : status;
    return facts({ short: `take${number}${shot ? `-${shotName(store, shot)}` : ""}`, is: "take", label: `Take ${number}${shot ? ` of shot ${shotName(store, shot)}` : ""}`, state, assetId });
  },
  drawing: (store, id) => {
    const scene = store.get("scene", id);
    if (!scene) return undefined;
    const drawing = drawingOf(store, scene);
    // A clip, or a picture he put there himself.
    const shown = drawing?.take ?? shotsOf(store, scene).map((shot) => takeInFilm(store, shot)).find(Boolean);
    const assetId = shown?.data.assetId ?? scene.data.frameAssetId;
    const waits = drawing ? waitsFor(store, drawing.shot).map(({ data }) => data.name) : [];
    const old = drawing && isOldDrawing(store, drawing.shot, drawing.take) && "drawn before you changed this scene";
    const people = [...new Set(shotsOf(store, scene).flatMap(({ data }) => data.characterIds))].flatMap((each) => store.get("character", each)?.data.name ?? []);
    const state = list(drawingNews(store, scene)?.words ?? old, !assetId && "no picture yet", waits.length > 0 && `waits for ${waits.join(" and ")}`);
    return facts({ short: `picture${numberOf(store, scene)}`, is: "picture", label: `The picture of scene ${numberOf(store, scene)}${people.length > 0 ? `, showing ${people.join(" and ")}` : ""}`, state, assetId });
  },
  place: (store, id, part) => {
    const character = store.get("character", id);
    if (!character) return undefined;
    const places: Place[] = [...(character.data.sheet ?? []), ...(character.data.looks ?? []).flatMap((look) => look.sheet)];
    const place = places.find((each) => each.id === part);
    const [kind = "", feeling = ""] = place ? [place.place, place.feeling] : part.split("/");
    const short = slug([kind === "threeQuarter" ? "three-quarter" : kind, feeling || (place?.label ?? "")].filter(Boolean).join("-"));
    const what = kind === "face" ? "face" : kind === "clip" ? "clip" : "picture";
    if (!place) return facts({ short, is: what, label: feeling || kind, state: "empty" });
    const [first] = picturesIn(place);
    const { length: more } = place.candidateIds;
    const isPhoto = store.get("asset", first)?.data.photoOfPerson === true;
    const outfit = character.data.outfits?.find((each) => each.id === place.outfitId)?.name;
    const state = !first ? "empty" : isPhoto ? "only a photo, nothing drawn yet" : place.assetId ? list("approved", more > 0 && `${more} more to choose from`) : more > 1 ? `new, choose from ${more}` : "new, waits for a yes";
    return facts({ short, is: what, label: list(`${nameOf(place)} of ${character.data.name || "this person"}`, outfit && `in ${outfit}`), state, assetId: first });
  },
  character: (store, id) => {
    const character = store.get("character", id);
    if (!character) return undefined;
    const { name, stage, likeness } = character.data;
    return facts({ short: slug(name) || "person", is: "person", label: name || "Unnamed", state: list(stage === "mockup" ? "new, not decided yet" : stage === "extra" ? "an extra" : "approved", LIKENESS[likeness].label.toLowerCase()) });
  },
  set: (store, id) => {
    const set = store.get("set", id);
    return set && facts({ short: slug(set.data.name) || "set", is: set.data.category, label: list(set.data.name || "Unnamed", brief(set.data.description, 120)), assetId: set.data.referenceAssetIds[0] });
  },
  project: (store, id) => {
    const project = store.get("project", id);
    if (!project) return undefined;
    const { title, type, stage, archived } = project.data;
    const workspace = productAt(store, project.data.productId ?? project.data.brandId)?.name;
    return facts({ short: slug(title) || "project", is: "project", label: list(title || "Untitled", type, workspace && `for ${workspace}`), state: archived ? "put away" : stage });
  },
  workspace: (store, id) => {
    const product = productAt(store, id);
    return product && facts({ short: slug(product.name) || "workspace", is: "workspace", label: product.name });
  },
  campaign: (store, id) => {
    const campaign = store.get("campaign", id);
    return campaign && facts({ short: slug(campaign.data.name) || "campaign", is: "campaign", label: list(campaign.data.name, campaign.data.brief && brief(campaign.data.brief, 120)) });
  },
  cut: (store, id) => {
    const cut = store.get("cut", id);
    if (!cut) return undefined;
    const { name, number, status, sections, format } = cut.data;
    return facts({ short: `cut${number}`, is: "cut", label: list(`Cut ${number}: ${name}`, formatLength(sections.reduce((sum, each) => sum + each.frames, 0), format.fps), `${format.width} by ${format.height}`), state: status });
  },
  asset: (store, id) => {
    const asset = store.get("asset", id);
    if (!asset) return undefined;
    const { name, media, rights, durationMs, photoOfPerson } = asset.data;
    return facts({ short: slug(name.replace(/\.\w+$/, "")) || "file", is: media === "image" ? "picture" : media, label: list(brief(name, 80), durationMs !== undefined && `${(durationMs / 1000).toFixed(1)} s`), state: list(rights === "cleared" ? "" : `rights ${rights}`, photoOfPerson && "a photo of a real person", !posterOf(asset.data) && media === "video" && "no preview yet"), assetId: id });
  },
  note: (store, id) => {
    const note = store.get("note", id);
    return note && facts({ short: "note", is: "note", label: list(`“${brief(note.data.body)}”`, note.data.reply && `answered “${brief(note.data.reply, 160)}”`), state: list(note.data.state, note.data.source !== "owner" && `from ${note.data.seat ?? note.data.source}`) });
  },
};

export const factsOf = (store: Store, { kind, id, part }: Tag): Facts | undefined => DESCRIBE[kind]?.(store, id, part);
