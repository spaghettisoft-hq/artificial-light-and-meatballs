import { actTogether } from "../crew/ask";
import { isGoing, startWork, type Work, workOf } from "../crew/jobs";
import { decidedFront, decideVersions } from "../cast/front-choice";
import { frontOf, isPartOfWhole } from "../cast/making";
import { putIn } from "../cast/sheet";
import { type Wish, wish } from "../cards/note";
import { castingOf } from "../cards/voices";
import { drawWaiting } from "../production/draw-rest";
import { redrawAll } from "../board/Draw";
import { drawingOf, peopleShown, waitsFor } from "../production/drawing";
import { canRedraw } from "../production/stills";
import { plainName, type ScratchVoice, speaks } from "../film";
import { type DataOf, type EntityOf, newId, type PatchOf } from "../protocol";
import type { Store, Transaction } from "../store";
import { beatsOf, isLocked, type Scene, scenesOf, shotsOf } from "../story/read";

export type Person = EntityOf<"character">;
/** What somebody new might look like, with the words it was drawn from. */
export type Version = NonNullable<DataOf<"character">["mockups"]>[number];

/** How many pictures there are at first. */
const FIRST = 3;

/** Everybody ALM cast in this film: those it took from the cast, and those the script brought. */
const castOf = (store: Store, projectId: string): { role: string; person: Person }[] =>
  (store.get("project", projectId)?.data.casting ?? []).flatMap(({ role, characterId }) => {
    const person = store.get("character", characterId);
    return person ? [{ role, person }] : [];
  });

/** Somebody is new in the film that had pictures of them made, also once he has said yes. In the next one they are in the cast. */
const isNewHere = (store: Store, projectId: string, { id, data }: Person): boolean => data.stage === "mockup" || workOf(store, "mockup", projectId).some(({ input }) => input.characterId === id);

/**
 * Everybody of this film who has a card, in the order they come up: whoever the script brought, and whoever he has said
 * yes to, so that he can have them made again. It goes by what is known of them. The jobs that drew them don't stay.
 */
export function newPeople(store: Store, projectId: string): Person[] {
  const all = castOf(store, projectId).flatMap(({ person }) => (isNewHere(store, projectId, person) || (isCast(person) && person.data.likeness !== "blocked" && frontOf(person.data)) ? [person] : []));
  if (all.length < 2) return all;
  const beats = scenesOf(store, projectId).flatMap((scene) => beatsOf(store, scene));
  const at = new Map(all.map((one) => [one.id, beats.findIndex((beat) => speaks(beat, one))]));
  const place = (one: Person) => ((at.get(one.id) ?? -1) < 0 ? beats.length : (at.get(one.id) ?? 0));
  return all.toSorted((a, b) => place(a) - place(b));
}

/** Those he hasn't decided about. */
export const undecided = (store: Store, projectId: string): Person[] => newPeople(store, projectId).filter(({ data }) => data.stage === "mockup");

/** Everybody a scene can't be drawn without, because he hasn't said yes to them. */
export function waitedFor(store: Store, scene: Scene): readonly Person[] {
  const [shot] = shotsOf(store, scene);
  return shot ? waitsFor(store, shot) : [];
}

/** The scenes somebody is in, with their numbers. */
export const scenesWith = (store: Store, projectId: string, { id }: Person): { scene: Scene; number: number }[] =>
  scenesOf(store, projectId).flatMap((scene, index) => {
    const [shot] = shotsOf(store, scene);
    return shot && peopleShown(store, shot).some((one) => one.id === id) ? [{ scene, number: index + 1 }] : [];
  });

const peopleShownIn = (store: Store, scene: Scene): string[] => shotsOf(store, scene).slice(0, 1).flatMap((shot) => peopleShown(store, shot).map(({ id }) => id));

/** How they could look, oldest first. The front of somebody who came another way is the first of them. */
export function versionsOf({ data }: Person): Version[] {
  const { mockups = [], stage, description, wardrobe } = data;
  const front = stage === "mockup" ? undefined : frontOf(data);
  return front && !mockups.some(({ assetId }) => assetId === front) ? [{ assetId: front, description, wardrobe }, ...mockups] : mockups;
}
/** What he asked for when this one was made. */
export const wishOn = (version: Version | undefined): Wish | undefined => wish.safeParse(version?.note).data;

/** The pictures to look at side by side: the three that were drawn together, or the one he changed and what came of it. */
export function besides(versions: readonly Version[], last: Version | undefined): Version[] {
  // Each new picture brings the list afresh, so the one that is up may be an object from before.
  const up = versions.find(({ assetId }) => assetId === last?.assetId);
  if (!up) return [];
  const before = versions.find(({ assetId }) => assetId === up.over);
  if (before) return [before, up];
  const fresh = versions.filter(({ over }) => !over);
  // What he asked for says which came together. The first time he may have said yes before all of them were there.
  const isWithIt = (one: Version | undefined) => one !== undefined && JSON.stringify(one.note) === JSON.stringify(up.note);
  const at = fresh.indexOf(up);
  let first = at;
  while (isWithIt(fresh[first - 1])) first -= 1;
  const from = first + Math.floor((at - first) / FIRST) * FIRST;
  return fresh.slice(from, from + FIRST).filter(isWithIt);
}

/** What came last: those that were drawn together, or the one he changed. */
const newestOf = (versions: readonly Version[], last: Version): Version[] => (last.over ? [last] : besides(versions, last));

/** He said yes to them before, also when that was before there were versions. */
const isCast = ({ data }: Person): boolean => (data.stage ?? "approved") === "approved";

/**
 * There are new versions of somebody he has said yes to, and he hasn't chosen yet: they stay as they are until then.
 * Whatever was there when their sheet was first made is no question any more.
 */
export function isAgain(person: Person): boolean {
  const all = versionsOf(person);
  const [last, front] = [all.at(-1), frontOf(person.data)];
  if (!isCast(person) || !last || !front) return false;
  if (newestOf(all, last).some(({ assetId }) => assetId === front)) return false;
  return last.assetId > decidedSince(person);
}

/** Whatever is older than this he has decided about: the front they have, or what he has gone past since. When their sheet was drawn says nothing, because that can be long after he asked for more. */
function decidedSince(person: Person): string {
  const [front, now] = [frontOf(person.data) ?? "", decidedFront(person.id, undefined)];
  return front > now ? front : now;
}

/** He wanted somebody he has made again, and nothing came of it, or it waits for room. The job that says so. */
export function stuckFor(store: Store, projectId: string, person: Person): Work | undefined {
  const last = isCast(person) ? triedFor(store, projectId, person) : undefined;
  return last && last.id > decidedSince(person) ? last : undefined;
}

/** The last ones he asked for himself, when nothing came of them so far. */
const triedFor = (store: Store, projectId: string, person: Person): Work | undefined =>
  troubleFor(store, projectId, person) === undefined ? undefined : workOf(store, "mockup", projectId).findLast(({ input }) => input.characterId === person.id && input.run === undefined);

/** The pictures of somebody that are on their way. */
export const comingFor = (store: Store, projectId: string, { id }: Person): Work | undefined => workOf(store, "mockup", projectId).findLast((work) => isGoing(work) && work.input.characterId === id);

/** The last ones he asked for, when nothing came of them. */
export function failedFor(store: Store, projectId: string, { id }: Person): Work | undefined {
  const last = workOf(store, "mockup", projectId).findLast((work) => work.input.characterId === id);
  return last?.status === "failed" ? last : undefined;
}

/** Why there is no picture, or no new one: it couldn't be drawn, or drawing waits until there is room again. */
export function troubleFor(store: Store, projectId: string, person: Person): string | undefined {
  const failed = failedFor(store, projectId, person);
  if (failed) return `They couldn’t be drawn. ${failed.error ?? ""}`.trim();
  const held = store.list("job", projectId).findLast(({ data }) => data.type === "mockup" && data.input.characterId === person.id && data.status === "queued" && data.notBefore);
  return held && (held.data.progress?.message || "Drawing waits until there is room in the ChatGPT week again.");
}

// What he decides

/** `next` draws what waited for this. The drawings write down who is in them, and one undo takes back all of it. */
function decide(store: Store, projectId: string, label: string, build: (tx: Transaction) => void, next: () => void = () => drawWaiting(store, projectId)): void {
  const id = store.change(label, build);
  const known = new Set(store.steps.map(({ changeId }) => changeId));
  next();
  const steps = store.steps.map(({ changeId }) => changeId).filter((each) => !known.has(each));
  if (id && steps.length > 0) actTogether(store, [id, ...steps]);
}

/** How somebody without a voice of their own sounds in this film. */
function voiceHeard(store: Store, projectId: string, person: Person): ScratchVoice | undefined {
  const beat = store.list("beat", projectId).find((one) => one.data.line.trim() && speaks(one, person));
  return beat && castingOf(store, projectId).voiceOf(beat);
}

/**
 * What another front changes about somebody he had said yes to. What was drawn from the old one is no longer them,
 * so it waits behind the new pictures, and the way that was tried out with the old face goes. What he put on the
 * sheet himself stays, and so does every other outfit.
 */
function insteadOf(store: Store, { data }: Person, { sheet }: { sheet: NonNullable<DataOf<"character">["sheet"]> }, { wardrobe }: Version): PatchOf<"character"> {
  const old = frontOf(data);
  if (!old) return {};
  const isOld = (id: string | undefined): boolean => store.get("asset", id)?.data.madeFrom?.includes(old) ?? false;
  return {
    sheet: sheet.map((place) => {
      const { assetId, ...rest } = place;
      return place.place !== "front" && isPartOfWhole({ ...place, outfitId: place.outfitId === data.usualOutfitId ? undefined : place.outfitId }) && assetId && isOld(assetId) ? { ...rest, candidateIds: [assetId, ...place.candidateIds] } : place;
    }),
    ...(data.recipes && { recipes: data.recipes.filter(({ referenceAssetIds }) => !referenceAssetIds.includes(old)) }),
    // Their usual outfit is described twice, and both are about what they wear in this picture.
    ...(wardrobe && data.outfits && { outfits: data.outfits.map((outfit) => (outfit.id === data.usualOutfitId && outfit.words === data.wardrobe ? { ...outfit, words: wardrobe } : outfit)) }),
  };
}

/** Has their scenes in this film drawn again. Those he called Ready stay as they are, and he hears about them. */
function drawAgain(store: Store, projectId: string, people: readonly Person[]): void {
  const theirs = scenesOf(store, projectId).filter((scene) => people.some((person) => scenesWith(store, projectId, person).some((one) => one.scene.id === scene.id)) && drawingOf(store, scene));
  redrawAll(store, projectId, theirs.filter((scene) => !isLocked(scene)));
  const kept = theirs.filter(isLocked).length;
  if (kept > 0) store.say(`${kept === 1 ? "One scene" : `${kept} scenes`} you called Ready ${kept === 1 ? "keeps" : "keep"} the old ${people.length === 1 ? (people[0]?.data.name ?? "one") : "ones"}.`);
}

/**
 * Yes to these people as they look here. Their scenes are drawn from it, and the rest of them is made meanwhile.
 * Somebody he had said yes to before is this one from now on.
 */
export function sayYes(store: Store, projectId: string, asked: readonly { person: Person; up: Version }[]): void {
  const all = asked.filter(({ person, up }) => {
    const [front, versions] = [frontOf(person.data), versionsOf(person)];
    const last = versions.at(-1);
    // None of the new ones, or back to an older one than he had. So the newer ones are no question any more, here or on their page.
    // With his yes he lets go of that too, also of somebody new.
    const tried = triedFor(store, projectId, person)?.id ?? "";
    if (last && (tried || !newestOf(versions, last).includes(up) || (front ?? "") > up.assetId)) decideVersions(person.id, [last.assetId, front ?? "", tried].toSorted().at(-1) ?? last.assetId);
    return !isCast(person) || front !== up.assetId;
  });
  const [first] = all;
  if (!first) return;
  const again = all.map(({ person }) => person).filter((person) => isCast(person) && frontOf(person.data));
  if (again.length > 0) {
    store.holdTakes(scenesOf(store, projectId).flatMap((scene) => {
      // One that is on its way would never be seen behind it.
      const drawing = !isLocked(scene) && canRedraw(store, scene) && again.some((person) => peopleShownIn(store, scene).includes(person.id)) ? drawingOf(store, scene) : undefined;
      return drawing && !drawing.shot.data.pickedTakeId ? [{ shotId: drawing.shot.id, takeId: drawing.take.id }] : [];
    }));
  }
  decide(store, projectId, all.length === 1 ? `Cast ${first.person.data.name}` : `Cast ${all.length} people`, (tx) => {
    for (const { person, up } of all) {
      const { assetId, description, wardrobe } = up;
      const { sheet, referenceAssetIds } = putIn(person.data, { place: "front" }, assetId, { newId, isPhoto: false });
      // It leads, so the cast and a paid picture show this face, and not a photo or who they were.
      const front = { sheet, referenceAssetIds: [...new Set([assetId, ...referenceAssetIds])] };
      // He said yes to the voice as well, and without one they would get another.
      const voice = person.data.voice ?? voiceHeard(store, projectId, person);
      tx.patch("character", person.id, { ...front, ...(again.includes(person) && { ...insteadOf(store, person, front, up), mockups: versionsOf(person) }), stage: "approved", ...(description && { description }), ...(wardrobe && { wardrobe }), ...(voice && { voice }) });
    }
  }, () => {
    if (again.length < all.length) drawWaiting(store, projectId);
    if (again.length > 0) drawAgain(store, projectId, again);
  });
  for (const { person } of all) startWork(store, "develop", projectId, { characterId: person.id });
}

/** Somebody who only walks through. The scenes make them up. */
export function letThrough(store: Store, projectId: string, person: Person): void {
  decide(store, projectId, `${person.data.name} is an extra`, (tx) => tx.patch("character", person.id, { stage: "extra" }));
}

/** Whoever he has. What is only sketched for a film is nobody yet. */
export const castToPick = (store: Store, projectId: string, person: Person): Person[] =>
  store.list("character").filter((one) => one.id !== person.id && (one.projectId === null || one.projectId === projectId) && (one.data.stage ?? "approved") === "approved" && one.data.likeness !== "blocked" && one.data.name.trim());

/** Another name in a text, where the old one is a name. "The host" stays the host. */
function renamed(text: string, before: string, after: string): string {
  const name = before.trim().replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
  return name ? text.replace(new RegExp(`(?<![\\p{L}\\p{N}])(?<!\\b[Tt]he )${name}(?![\\p{L}\\p{N}])`, "gu"), after.trim()) : text;
}

/**
 * Somebody from the cast plays this one, everywhere in the film: who speaks, who is in the picture, and the name in
 * the words. Whoever was only made up for it goes. An approved scene opens for it, or stays as it is with
 * `keepApproved`. Returns how many stayed.
 */
export function putInPlace(store: Store, projectId: string, person: Person, other: Person, { keepApproved = false }: { keepApproved?: boolean } = {}): number {
  const [before, after] = [person.data.name, other.data.name];
  let [kept, changed] = [0, 0];
  decide(store, projectId, `${after} plays ${before}`, (tx) => {
    const swap = (ids: readonly string[]) => [...new Set(ids.map((id) => (id === person.id ? other.id : id)))];
    for (const scene of scenesOf(store, projectId)) {
      const { title, action, ways } = scene.data;
      const beats = beatsOf(store, scene).flatMap((beat) => {
        const isTheirs = speaks(beat, person);
        const next = { line: renamed(beat.data.line, before, after), action: renamed(beat.data.action, before, after) };
        return isTheirs || next.line !== beat.data.line || next.action !== beat.data.action ? [{ id: beat.id, next: { ...next, ...(isTheirs && { speaker: after, characterId: other.id }) } }] : [];
      });
      const shots = shotsOf(store, scene).filter(({ data }) => [...data.characterIds, ...(data.leftOutIds ?? [])].includes(person.id));
      const next = { title: renamed(title, before, after), action: renamed(action, before, after) };
      if (beats.length + shots.length === 0 && next.title === title && next.action === action) continue;
      if (keepApproved && isLocked(scene)) {
        kept += 1;
        continue;
      }
      changed += 1;
      const others = ways?.map((way) => ({ ...way, action: renamed(way.action, before, after), lines: way.lines.map((line) => ({ ...line, text: renamed(line.text, before, after), ...(line.speaker && { speaker: plainName(line.speaker) === plainName(before) ? after : line.speaker }) })) }));
      // One he said yes to opens for it.
      tx.patch("scene", scene.id, { ...next, ...(others && { ways: others }), ...(isLocked(scene) && { status: "revise" }) });
      for (const { id, next: words } of beats) tx.patch("beat", id, words);
      for (const { id, data } of shots) tx.patch("shot", id, { characterIds: swap(data.characterIds), ...(data.leftOutIds && { leftOutIds: swap(data.leftOutIds) }) });
    }
    const casting = store.get("project", projectId)?.data.casting ?? [];
    const isKnown = casting.some(({ characterId }) => characterId === person.id);
    // Only approved scenes have them, and it was done for the rest before.
    if (kept > 0 && changed === 0 && !isKnown) return;
    tx.patch("project", projectId, { casting: isKnown ? casting.map((each) => (each.characterId === person.id ? { ...each, characterId: other.id } : each)) : [...casting, { role: before, characterId: other.id }] });
    if (person.data.stage === "mockup" && kept === 0) tx.delete(person.id);
  });
  return kept;
}

/** Whom ALM took from the cast by itself, and for which role. Whoever the script calls by their name is no surprise. */
export const takenFromCast = (store: Store, projectId: string): { role: string; person: Person }[] =>
  castOf(store, projectId).filter(({ role, person }) => plainName(role) !== plainName(person.data.name) && (person.data.stage ?? "approved") === "approved" && !isNewHere(store, projectId, person));

/** Gives somebody another name, also in the script. */
export function rename(store: Store, projectId: string, person: Person, name: string): string | null {
  const before = person.data.name;
  return store.change(`Call ${before} ${name}`, (tx) => {
    tx.patch("character", person.id, { name });
    for (const scene of scenesOf(store, projectId)) {
      if (isLocked(scene)) continue;
      tx.patch("scene", scene.id, { title: renamed(scene.data.title, before, name), action: renamed(scene.data.action, before, name) });
      for (const beat of beatsOf(store, scene)) tx.patch("beat", beat.id, { line: renamed(beat.data.line, before, name), action: renamed(beat.data.action, before, name), ...(speaks(beat, person) && { speaker: name, characterId: person.id }) });
    }
  });
}
