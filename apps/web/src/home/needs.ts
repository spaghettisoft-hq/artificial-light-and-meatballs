import { countOf, requestSpot } from "../production/booking";
import { isForDrawing } from "../production/drawing";
import { shotTitle } from "../production/read";
import { providerName } from "../production/standing";
import { pictureOf, scenePicture } from "../projects/film-facts";
import { lastRun } from "../production/run";
import { goingOn, oddOnes, oddSentence, readyCut } from "../production/shoot/outcome";
import { type EntityOf, priceAt } from "../protocol";
import { inWords, sumByUnit } from "../protocol/credits";
import { projectHref, type Spot } from "../shell/router";
import type { Store } from "../store";
import { scenesOf } from "../story/read";

export type Need = {
  id: string;
  /** What to do, starting with the verb, short enough to read at a glance. */
  text: string;
  /** Which film, and one fact more when it helps him choose. */
  about: string;
  picture: string | null;
  href: string;
  /** A cut to watch. It plays as soon as he presses. */
  cut?: { projectId: string; cutId: string } | undefined;
};

type Project = EntityOf<"project">;
/** What one film needs. `scene` picks the picture. */
type Found = { id: string; text: string; detail?: string; href: string; cut?: Need["cut"]; scene?: string | undefined };

const count = (n: number, one: string) => `${n} ${one}${n === 1 ? "" : "s"}`;

/**
 * Everything that waits on the director, most costly to ignore first: money, then what holds a film up. A film
 * has one line for each kind of thing, so ten notes are one line and not ten.
 */
export function needsOf(store: Store): Need[] {
  const projects = store.list("project").filter(({ data }) => !data.archived);
  const kinds = [approvals, unclear, verdicts, odd, choices, notes, findings, scenes, stuck, failures];
  const found = kinds.flatMap((find) => projects.flatMap((project) => find(store, project).map((need) => toNeed(store, project, need))));
  return [...stopped(store), ...found];
}

function toNeed(store: Store, { id, data }: Project, { scene, detail, ...need }: Found): Need {
  const about = [data.title, detail].filter(Boolean).join(" · ");
  // What is about the whole film has the film's own picture, or its first one.
  const picture = scenePicture(store, scene) ?? pictureOf(store, data.coverAssetId) ?? scenePicture(store, scenesOf(store, id)[0]?.id);
  return { ...need, about, picture };
}

/** A provider that charged too much holds up every film, so it belongs to none of them. */
function stopped(store: Store): Need[] {
  const names = new Set(store.list("job").flatMap(({ data }) => (data.paid?.stoppedProvider ? [data.paid.provider] : [])));
  return [...names].map((name) => ({ id: `stopped-${name}`, text: `Let ${providerName(name)} go on, or not`, about: "It charged more than its price", picture: null, href: "/queue" }));
}

function approvals(store: Store, { id: projectId }: Project): Found[] {
  const asked = store.list("approval", projectId).filter(({ data }) => data.status === "requested");
  return asked.map(({ id, data }) => {
    const shot = store.get("shot", data.shotIds[0]);
    const href = projectHref(projectId, { ...(shot && { shot: shot.id }), open: requestSpot(id) }, "produce");
    return { id, text: `Approve ${priceAt(data.provider, data.capCenticredits)}`, detail: countOf(data.shotIds.length, data.beatIds?.length ?? 0), href, scene: shot?.data.sceneId };
  });
}

function unclear(store: Store, { id: projectId }: Project): Found[] {
  const lost = store.list("job", projectId).filter(({ data }) => data.paid?.state === "unknown");
  const [first] = lost;
  if (!first) return [];
  const { shotId, beatId } = first.data.input;
  const shot = store.get("shot", String(shotId)) ?? store.list("shot", projectId).find(({ data }) => data.beatIds.includes(String(beatId)));
  const held = inWords(sumByUnit(lost.flatMap(({ data: { paid } }) => (paid ? [{ provider: paid.provider, hundredths: paid.reservedCenticredits }] : []))));
  const text = lost.length === 1 ? "Settle an unclear charge" : `Settle ${lost.length} unclear charges`;
  return [{ id: `unclear-${projectId}`, text, detail: `${held} held`, href: shot ? projectHref(projectId, { shot: shot.id }, "produce") : "/queue", scene: shot?.data.sceneId }];
}

/** Only the newest cut. An older one that never got an answer has been overtaken. */
function verdicts(store: Store, { id }: Project): Found[] {
  const first = readyCut(store, id);
  if (first) return [{ id: first, text: "Watch your first cut", detail: "it’s ready", href: projectHref(id, { view: "review", cut: first, f: 0 }, "edit"), cut: { projectId: id, cutId: first } }];
  const [cut] = store.list("cut", id).sort((a, b) => b.data.number - a.data.number);
  return cut?.data.status === "ready" ? [{ id: cut.id, text: `Watch ${cut.data.name}`, detail: "waiting for your yes", href: projectHref(id, { view: "review", cut: cut.id, f: 0 }, "edit"), cut: { projectId: id, cutId: cut.id } }] : [];
}

/** What ALM shot and couldn't get right. */
function odd(store: Store, { id }: Project): Found[] {
  const all = oddOnes(store, id);
  const [first] = all;
  return first ? [{ id: `odd-${id}`, text: oddSentence(all.length), ...(all.length === 1 && { detail: first.why }), href: projectHref(id, { shot: first.shot.id }, "produce"), scene: first.shot.data.sceneId }] : [];
}

/** Takes that nobody compared. Where ALM did, the better one is in the film already. */
function choices(store: Store, { id: projectId }: Project): Found[] {
  if (goingOn(store, projectId)) return [];
  const ready = new Map<string, number>();
  for (const { data } of store.list("take", projectId)) if (data.status === "ready" && !data.critic && !isForDrawing(data)) ready.set(data.shotId, (ready.get(data.shotId) ?? 0) + 1);
  const open = store.list("shot", projectId).filter((shot) => !shot.data.pickedTakeId && (ready.get(shot.id) ?? 0) > 1);
  const [first] = open;
  if (!first) return [];
  const text = open.length === 1 ? `Choose from ${count(ready.get(first.id) ?? 0, "take")}` : `Choose takes for ${count(open.length, "shot")}`;
  const at = { scene: first.data.sceneId, shot: first.id };
  return [{ id: `takes-${projectId}`, text, ...(open.length === 1 && { detail: shotTitle(store, first) }), href: projectHref(projectId, at, "produce"), scene: at.scene }];
}

/** Only the note. Its room knows which frame that is, even after the film around it has changed. */
const hrefOfNote = (projectId: string, { id, data }: EntityOf<"note">) =>
  projectHref(projectId, { view: "review", note: id, ...(data.target.cutId && { cut: data.target.cutId }) }, "edit");

const notesThat = (store: Store, projectId: string, is: (data: EntityOf<"note">["data"]) => boolean) => store.list("note", projectId).filter(({ data }) => is(data));

function notes(store: Store, { id }: Project): Found[] {
  const done = notesThat(store, id, ({ state }) => state === "done");
  const [first] = done;
  if (!first) return [];
  const detail = done.length === 1 ? first.data.reply : undefined;
  return [{ id: `notes-${id}`, text: `Look at ${count(done.length, "finished note")}`, ...(detail && { detail }), href: hrefOfNote(id, first), scene: first.data.target.sceneId }];
}

function findings(store: Store, { id }: Project): Found[] {
  const found = notesThat(store, id, ({ state, source }) => state === "draft" && source === "panel");
  const [first] = found;
  return first ? [{ id: `panel-${id}`, text: `Answer ${count(found.length, "finding")}`, detail: "from the panel", href: hrefOfNote(id, first), scene: first.data.target.sceneId }] : [];
}

/** Scenes to judge, once a film is that far and no whole cut is waiting. */
function scenes(store: Store, project: Project): Found[] {
  const { id, data } = project;
  if ((data.stage !== "cut" && data.stage !== "review") || verdicts(store, project).length > 0) return [];
  const open = store.list("scene", id).filter((scene) => scene.data.status !== "approved");
  const [first] = open;
  return first ? [{ id: `scenes-${id}`, text: `Say yes or no to ${count(open.length, "scene")}`, href: projectHref(id, { view: "review", scene: first.id }, "edit"), scene: first.id }] : [];
}

/** What the studio did by itself and couldn't finish. One line for all of it. */
function stuck(store: Store, { id }: Project): Found[] {
  const run = lastRun(store, id);
  if (!run) return [];
  const { state, missing, why } = run;
  // Without a script it stopped while they wrote it. Later on it is a drawing that is missing.
  const isWritten = scenesOf(store, id).length > 0;
  const at = { id: `run-${id}`, href: projectHref(id, {}, isWritten ? "rough-cut" : "script") };
  if (state === "going" || state === "waiting") return [];
  if (missing > 0) return [{ ...at, text: `Look at ${count(missing, "scene")} without a drawing`, ...(why && { detail: why }) }];
  // Once there is a script, from him or from another run, it doesn't hold anything up.
  return state === "failed" && !isWritten ? [{ ...at, text: why ?? "Something stopped halfway" }] : [];
}

/** Work that stopped and isn't shown where it was asked for. Takes and voices are. */
function failures(store: Store, { id }: Project): Found[] {
  const failed = store.list("job", id).filter(({ data }) => data.status === "failed" && data.type !== "voice" && !data.paid && !data.input.run && data.input.ask !== "plan");
  return failed.map((job) => ({ id: job.id, text: job.data.error ?? "Something stopped halfway", href: projectHref(id, placeOf(job)) }));
}

function placeOf({ data: { input } }: EntityOf<"job">): Spot {
  return typeof input.cutId === "string" ? { cut: input.cutId } : {};
}
