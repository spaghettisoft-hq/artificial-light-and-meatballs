import { useSyncExternalStore } from "react";
import * as z from "zod/mini";
import type { Cut } from "../edit/shots";
import { familyOf, isSameLength, platformLabel, type Shape, shapeOf } from "../family/names";

export type FileKind = "master" | "web" | "tall" | "square" | "captions" | "stems" | "poster" | "page";
export type Audience = "public" | "private";

/** In the order he reads them. `said` is how each one goes in a sentence. */
export const FILES: readonly { kind: FileKind; label: string; detail: string; said: string }[] = [
  { kind: "master", label: "Master", detail: "Full quality", said: "the master" },
  { kind: "web", label: "Web", detail: "Up to 1080", said: "a web version" },
  { kind: "tall", label: platformLabel("9:16"), detail: "Cropped", said: "a 9:16" },
  { kind: "square", label: platformLabel("1:1"), detail: "Cropped", said: "a square" },
  { kind: "captions", label: "Captions", detail: "SRT and VTT", said: "captions" },
  { kind: "stems", label: "Stems", detail: "Three FLACs", said: "stems" },
  { kind: "poster", label: "Poster", detail: "The frame on screen", said: "a poster" },
  { kind: "page", label: "Guest page", detail: "One page, as a ZIP", said: "a page for guests" },
];

const saved = z.object({ files: z.array(z.string()), audience: z.enum(["public", "private"]), burn: z._default(z.boolean(), false) });
/** `burn` puts the captions on the picture, for places that play without sound. */
export type Choices = { files: readonly FileKind[]; audience: Audience; burn: boolean };
/** The shapes that need no cropped copy: the film's own, and those that have a version he framed himself. */
type Framed = readonly (string | undefined)[];
/** What this cut allows. Guests only see a cut that he approved. */
export type Limits = { framed: Framed; isApproved: boolean; /** Its own shape. The master says where that is watched. */ shape?: Shape | undefined };

/** Shapes count only when they show the same thing: a Short in 9:16 is no 9:16 of the film. */
export const limitsFor = (cut: Cut, cuts: readonly Cut[]): Limits => ({
  framed: familyOf(cut, cuts).flatMap((each) => (isSameLength(each, cut, cuts) ? [shapeOf(each.data.format)] : [])),
  isApproved: cut.data.status === "approved",
  shape: shapeOf(cut.data.format),
});

/** What several cuts can be asked for together. Each still gets only what it allows itself. */
export const limitsForAll = (all: readonly Limits[]): Limits => ({
  framed: all[0]?.framed.filter((shape) => all.every(({ framed }) => framed.includes(shape))) ?? [],
  isApproved: all.some(({ isApproved }) => isApproved),
});

/** In the address, it makes a page for guests as soon as the room opens. */
export const GUEST_PAGE = "guest-page";
export const FOR_GUESTS: Choices = { files: ["page"], audience: "public", burn: false };

const KEY = "alm.export";
const USUAL: Choices = { files: ["master", "web", "captions"], audience: "public", burn: false };
const listeners = new Set<() => void>();
let choices: Choices = read();

/** What he asked for last time is what he most likely wants now. */
function read(): Choices {
  try {
    const { files, audience, burn } = saved.parse(JSON.parse(localStorage.getItem(KEY) ?? "null"));
    const known = FILES.flatMap(({ kind }) => (files.includes(kind) ? [kind] : []));
    return known.length > 0 ? { files: known, audience, burn } : USUAL;
  } catch {
    return USUAL;
  }
}

export function choose(next: Partial<Choices>): void {
  const files = FILES.flatMap(({ kind }) => ((next.files ?? choices.files).includes(kind) ? [kind] : []));
  if (files.length === 0) return;
  choices = { files, audience: next.audience ?? choices.audience, burn: next.burn ?? choices.burn };
  try {
    localStorage.setItem(KEY, JSON.stringify(choices));
  } catch {
    // It asks for the usual next time.
  }
  for (const listener of [...listeners]) listener();
}

const subscribe = (listener: () => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
export const useChoices = (): Choices => useSyncExternalStore(subscribe, () => choices);

/**
 * What he gets. A private review has no master, because only a review carries the notice about rights,
 * and a master without one could go anywhere.
 */
export function filesFor({ files, audience }: Choices, limits: Limits): FileKind[] {
  const wanted = audience === "public" ? files : files.map((kind): FileKind => (kind === "master" ? "web" : kind));
  const found = offered(audience, limits).flatMap(({ kind }) => (wanted.includes(kind) ? [kind] : []));
  return found.length > 0 ? found : ["web"];
}

/** The files he can ask for. A page for guests leaves the studio, so everything in it has to be cleared. */
export const offered = (audience: Audience, { framed, isApproved, shape }: Limits) =>
  FILES.map((file) => (file.kind === "master" && shape ? { ...file, detail: platformLabel(shape) } : file)).filter(({ kind }) => {
    if (kind === "master") return audience === "public";
    if (kind === "page") return audience === "public" && isApproved;
    return !(kind === "tall" && framed.includes("9:16")) && !(kind === "square" && framed.includes("1:1"));
  });

/** What one cut gets of the files that several are asked for together. Nothing takes the place of a file that it can't have. */
export function filesThatFit(files: readonly FileKind[], audience: Audience, limits: Limits): FileKind[] {
  const found = offered(audience, limits).flatMap(({ kind }) => (files.includes(kind) ? [kind] : []));
  if (found.length > 0) return found;
  // A 9:16 of a cut that is 9:16 is the cut itself.
  const own = limits.shape === "9:16" ? "tall" : limits.shape === "1:1" ? "square" : undefined;
  return own && files.includes(own) ? ["web"] : [];
}

/** What several cuts are asked for with one press, which of them get something, and which can't have any of it. */
export type Plan = { limits: Limits; files: readonly FileKind[]; going: readonly Cut[]; skipped: readonly Cut[] };
export function planFor(choices: Choices, chosen: readonly Cut[], cuts: readonly Cut[]): Plan {
  const limits = limitsForAll(chosen.map((cut) => limitsFor(cut, cuts)));
  const files = filesFor(choices, limits);
  const fits = (cut: Cut) => filesThatFit(files, choices.audience, limitsFor(cut, cuts)).length > 0;
  return { limits, files, going: chosen.filter(fits), skipped: chosen.filter((cut) => !fits(cut)) };
}

/** "Cut 01 (1 draft skipped)", for the line that says what is made of what. */
export function nameOf({ going, skipped }: Plan): string {
  const [only] = going;
  const name = going.length === 1 && only ? only.data.name : `${going.length} cuts`;
  if (skipped.length === 0) return name;
  const what = skipped.every(({ data }) => data.status !== "approved") ? "draft" : "cut";
  return `${name} (${skipped.length} ${what}${skipped.length === 1 ? "" : "s"} skipped)`;
}

/** The names the worker knows them by. A poster is the frame he stopped on, or else the first that isn't black. */
export const presetsFor = (choices: Choices, limits: Limits, frame?: number): string[] => presetsOf(filesFor(choices, limits), choices, frame);

export function presetsOf(files: readonly FileKind[], choices: Pick<Choices, "audience" | "burn">, frame?: number): string[] {
  const at = frame === undefined ? "" : `@${frame}`;
  const shape = choices.audience === "private" ? "review" : "master";
  // The master stays clean, so that it can be used for anything.
  const burnt = choices.burn ? "+captions" : "";
  const names: Record<FileKind, string> = {
    master: "master", web: `review${burnt}`, tall: `${shape}-9x16${burnt}`, square: `${shape}-1x1${burnt}`, captions: "captions", stems: "stems", poster: `poster${at}`, page: `page${at}`,
  };
  return files.map((kind) => names[kind]);
}

/** "The master, a web version and captions of Cut 09". */
export function sentenceFor(choices: Choices, limits: Limits, name: string): string {
  const files = filesFor(choices, limits);
  const said = FILES.filter(({ kind }) => files.includes(kind)).map((file) => file.said);
  const last = said.at(-1) ?? "";
  const list = said.length > 1 ? `${said.slice(0, -1).join(", ")} and ${last}` : last;
  return `${list.charAt(0).toUpperCase()}${list.slice(1)} of ${name}${choices.audience === "private" ? ", for private review" : ""}`;
}
