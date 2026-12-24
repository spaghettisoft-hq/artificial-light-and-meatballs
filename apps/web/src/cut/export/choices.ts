import { useSyncExternalStore } from "react";
import * as z from "zod/mini";

type FileKind = "master" | "web" | "tall" | "square" | "captions" | "stems" | "poster" | "page";
export type Audience = "public" | "private";

/** In the order he reads them. `said` is how each one goes in a sentence. */
export const FILES: readonly { kind: FileKind; label: string; detail: string; said: string }[] = [
  { kind: "master", label: "Master", detail: "Full quality", said: "the master" },
  { kind: "web", label: "Web", detail: "Up to 1080", said: "a web version" },
  { kind: "tall", label: "9:16", detail: "Cropped", said: "a 9:16" },
  { kind: "square", label: "1:1", detail: "Cropped", said: "a square" },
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
export type Limits = { framed: Framed; isApproved: boolean };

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
export const offered = (audience: Audience, { framed, isApproved }: Limits) =>
  FILES.filter(({ kind }) => {
    if (kind === "master") return audience === "public";
    if (kind === "page") return audience === "public" && isApproved;
    return !(kind === "tall" && framed.includes("9:16")) && !(kind === "square" && framed.includes("1:1"));
  });

/** The names the worker knows them by. A poster is the frame he stopped on, or else the first that isn't black. */
export function presetsFor(choices: Choices, limits: Limits, frame?: number): string[] {
  const at = frame === undefined ? "" : `@${frame}`;
  const shape = choices.audience === "private" ? "review" : "master";
  // The master stays clean, so that it can be used for anything.
  const burnt = choices.burn ? "+captions" : "";
  const names: Record<FileKind, string> = {
    master: "master", web: `review${burnt}`, tall: `${shape}-9x16${burnt}`, square: `${shape}-1x1${burnt}`, captions: "captions", stems: "stems", poster: `poster${at}`, page: `page${at}`,
  };
  return filesFor(choices, limits).map((kind) => names[kind]);
}

/** "The master, a web version and captions of Cut 09". */
export function sentenceFor(choices: Choices, limits: Limits, name: string): string {
  const files = filesFor(choices, limits);
  const said = FILES.filter(({ kind }) => files.includes(kind)).map((file) => file.said);
  const last = said.at(-1) ?? "";
  const list = said.length > 1 ? `${said.slice(0, -1).join(", ")} and ${last}` : last;
  return `${list.charAt(0).toUpperCase()}${list.slice(1)} of ${name}${choices.audience === "private" ? ", for private review" : ""}`;
}
