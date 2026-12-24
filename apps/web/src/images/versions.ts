import type { TextSlot } from "../player/cards/design";
import { readTones } from "../player/cards/tones";
import type { DataOf, EntityOf } from "../protocol";
import type { Typed } from "../artboard/use-typed";
import { type Store, tieLine } from "../store";
import { cropFor } from "./options";
import { cropAround, middleOf, pictureShape, SIZES } from "./sizes";
import { readVersion, type Version, writeVersion } from "./version";

export type Cut = EntityOf<"cut">;
/** One picture on screen: the cut, and what it says. */
export type Made = { cut: Cut; version: Version };

const madeIn = (store: Store, projectId: string): Made[] =>
  store.list("cut", projectId).flatMap((cut) => {
    const version = readVersion(cut.data);
    return version ? [{ cut, version }] : [];
  });

/** Every version, oldest first. Its other sizes stand behind it. One whose first size is gone stands for itself. */
export function versionsIn(store: Store, projectId: string): Made[] {
  const all = madeIn(store, projectId);
  const known = new Set(all.map(({ cut }) => cut.id));
  return all.filter(({ cut }) => !cut.data.versionOf || !known.has(cut.data.versionOf)).sort((a, b) => a.cut.data.number - b.cut.data.number || a.cut.id.localeCompare(b.cut.id));
}

/** The version a size belongs to. */
export const headOf = (all: readonly Made[], { data, id }: Cut): string => (data.versionOf && all.some(({ cut }) => cut.id === data.versionOf) ? data.versionOf : id);

/**
 * A size and its twins, which say the very same: two devices can make one at the same moment. The first one is
 * shown and stands for them all. Whatever is done to one is done to every one, so they stay the same, and
 * nobody has to be moved off the one he is working on. A size that says anything else is a size of its own.
 */
function twinsOf(all: readonly Made[], made: Made): Made[] {
  const { versionOf } = made.cut.data;
  if (!versionOf) return [made];
  const says = JSON.stringify(made.version);
  return all.filter((each) => each.cut.data.versionOf === versionOf && JSON.stringify(each.version) === says).sort((a, b) => a.cut.id.localeCompare(b.cut.id));
}

function twinsIn(store: Store, cutId: string): Cut[] {
  const cut = store.get("cut", cutId);
  const all = madeIn(store, cut?.projectId ?? "");
  const made = all.find((each) => each.cut.id === cutId);
  return made ? twinsOf(all, made).map((each) => each.cut) : [];
}

/** The one of its twins that is shown. */
export const shownFor = (store: Store, cut: Cut): Cut => twinsIn(store, cut.id)[0] ?? cut;

/** The notes on a size and on its twins, whichever of them he is on. */
export function notesOn(store: Store, cutId: string): EntityOf<"note">[] {
  const ids = new Set([cutId, ...twinsIn(store, cutId).map(({ id }) => id)]);
  return store.list("note", store.get("cut", cutId)?.projectId).filter(({ data }) => ids.has(data.target.cutId ?? ""));
}

/** All sizes of one version, in the order of the set. */
export function sizesIn(store: Store, head: Cut): Made[] {
  const place = ({ version }: Made): number => SIZES.findIndex(({ width, height }) => width === version.width && height === version.height) % SIZES.length;
  const all = madeIn(store, head.projectId ?? "").filter(({ cut }) => cut.id === head.id || cut.data.versionOf === head.id);
  return all.filter((made) => twinsOf(all, made)[0] === made).sort((a, b) => place(a) - place(b));
}

const toCut = (version: Version, number: number, versionOf?: string): DataOf<"cut"> => ({
  name: `Version ${number}`,
  number,
  status: "draft",
  basis: {},
  ...(versionOf && { versionOf }),
  ...writeVersion(version),
});

/**
 * Keeps a design as the next version. Nothing before it changes. `brandId` is the brand it was made with.
 * The project is on it from here on, so that no brand on a project with versions means that he wants none.
 */
export function addVersion(store: Store, projectId: string, version: Version, brandId?: string): string {
  const number = Math.max(0, ...store.list("cut", projectId).map(({ data }) => data.number)) + 1;
  let id = "";
  store.change(`Start version ${number}`, (tx) => {
    id = tx.create("cut", { projectId, data: toCut(version, number) });
    if (brandId) tx.patch("project", projectId, { brandId });
  });
  return id;
}

/** What every size of a version has in common. Where things sit is each size's own. */
function shared({ words, colors, inks, picture, mark, face }: Version): Omit<Version, "design" | "crop" | "places" | "width" | "height"> {
  return { words, colors, inks, ...(picture && { picture }), ...(mark && { mark }), ...(face && { face }) };
}

function follow(own: Version, lead: Version): Version {
  const { design, crop, width, height } = own;
  const places = Object.fromEntries(Object.entries(own.places).filter(([piece]) => (piece === "logo" ? lead.mark : lead.words[piece as "title"])));
  const next: Version = { design, crop, places, width, height, ...shared(lead) };
  // Another picture has its subject somewhere else.
  return own.picture?.id === lead.picture?.id ? next : { ...next, crop: cropFor(lead.picture, design, own) };
}

/** What a hand did, as a step from one version to the next. Never a finished copy, because another device may have changed something else meanwhile. */
export type Edit = (version: Version) => Version;

/** This size and every other one of the same version, by id. */
export function siblingsOf(store: Store, id: string): ReadonlySet<string> {
  const cut = store.get("cut", id);
  const all = madeIn(store, cut?.projectId ?? "");
  return new Set([id, ...(cut ? all.filter((other) => headOf(all, other.cut) === headOf(all, cut)).map((other) => other.cut.id) : [])]);
}

/** Does an edit to one size as it is now, in one step. Words, colors and pictures change in its other sizes too. False when that size is gone. */
export function editVersion(store: Store, id: string, edit: Edit, label: string, changeId?: string): boolean {
  const cut = store.get("cut", id);
  const old = cut && readVersion(cut.data);
  if (!cut?.projectId || !old) return false;
  const next = edit(old);
  const isShared = JSON.stringify(shared(old)) !== JSON.stringify(shared(next));
  const all = madeIn(store, cut.projectId);
  const head = headOf(all, cut);
  const twins = new Set(twinsIn(store, id).map((each) => each.id));
  store.change(label, (tx) => {
    for (const each of twins) tx.patch("cut", each, writeVersion(next));
    if (!isShared) return;
    for (const other of all) {
      if (!twins.has(other.cut.id) && headOf(all, other.cut) === head) tx.patch("cut", other.cut.id, writeVersion(follow(other.version, next)));
    }
  }, changeId);
  return true;
}

export const withWords =
  (typed: Typed): Edit =>
  (now) => ({ ...now, words: { ...now.words, ...Object.fromEntries(Object.entries(typed).map(([slot, { words }]) => [slot, words])) } });

/** What each line of this version says by now. */
export function wordsNow(store: Store, id: string): Readonly<Record<string, string>> | undefined {
  const cut = store.get("cut", id);
  return cut && readVersion(cut.data)?.words;
}

/** Saves lines he typed. Where somebody else wrote on the same line meanwhile, his are on the picture and one sentence says so. */
export function writeWords(store: Store, id: string, typed: Typed): boolean {
  const now = wordsNow(store, id);
  if (!now || !editVersion(store, id, withWords(typed), "Change the words")) return false;
  const ties = Object.entries(typed).flatMap(([slot, { words, base }]) => {
    const theirs = now[slot] ?? "";
    return theirs === base || theirs === words || !theirs.trim() ? [] : [{ mine: words, theirs }];
  });
  const line = tieLine(ties);
  if (line) store.say(line);
  return true;
}

/** Gives these lines the color that reads best where they are. */
export const readably =
  (slots: readonly TextSlot[]): Edit =>
  (now) => ({ ...now, inks: Object.fromEntries(Object.entries(now.inks).filter(([slot]) => !slots.some((each) => each === slot))) });

/** The same picture in another shape. The words lay themselves out again, and the crop keeps the same subject. */
export function reshape(version: Version, { width, height }: { width: number; height: number }, places: Version["places"] = {}): Version {
  const { design, crop, picture } = version;
  const tones = readTones(picture?.tones);
  const next = { ...version, width, height, places };
  if (!tones) return next;
  const middle = middleOf(crop, tones.ratio, pictureShape(design, version));
  return { ...next, crop: cropAround(middle, tones.ratio, pictureShape(design, next), crop.zoom) };
}

/**
 * Makes the sizes a version doesn't have yet, all in one step. Laying them out takes a moment, so they get
 * what the version says by now, and one that somebody made meanwhile isn't made again.
 */
export function addSizes(store: Store, head: Made, laidOut: readonly Version[]): void {
  const { projectId, data, id } = head.cut;
  const now = store.get("cut", id);
  const lead = now && readVersion(now.data);
  if (!lead) return;
  const known = sizesIn(store, now).map(({ version: { width, height } }) => `${width}x${height}`);
  const made = laidOut.filter(({ width, height }) => !known.includes(`${width}x${height}`)).map((version) => follow(version, lead));
  if (made.length === 0) return;
  store.change("Make every size", (tx) => {
    for (const version of made) tx.create("cut", { projectId, data: toCut(version, data.number, id) });
  });
}

export function keepVersion(store: Store, projectId: string, id: string): void {
  store.change(`Keep ${store.get("cut", id)?.data.name ?? "this one"}`, (tx) => tx.patch("project", projectId, { mainCutId: id }));
}

/** Takes a version away with all its sizes. Cmd+Z brings all of them back. */
export function removeVersion(store: Store, head: Cut): void {
  store.change(`Delete ${head.data.name}`, (tx) => {
    for (const id of siblingsOf(store, head.id)) tx.delete(id);
  });
}

/** Takes one size away, with its twins. The first one has the others on it, so it only goes with all of them. */
export function removeSize(store: Store, { id, data }: Cut, name: string): void {
  if (!data.versionOf) return;
  store.change(`Remove ${name}`, (tx) => {
    for (const twin of twinsIn(store, id)) tx.delete(twin.id);
  });
}
