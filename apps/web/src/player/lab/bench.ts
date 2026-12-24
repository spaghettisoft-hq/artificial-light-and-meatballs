import { buildFilm, type Entity, type Film, filmFromCut, withGap } from "../../film";
import { BufferStore } from "../audio/buffers";
import { Mixer } from "../audio/mixer";
import { placedSounds, planVoices } from "../audio/plan";
import type { ResolveUrl } from "../audio/plan";
import { VoicePool } from "../audio/voices";
import { FilmPlayer, mediaUrl } from "../player";
import { stripOf } from "../strip/Strip";
import { planPass } from "../transport";
import * as projects from "./project";

/** What the browser tests drive. */
export const labUrl: ResolveUrl = (media, id, use) =>
  projects.LAB_MEDIA + mediaUrl(media, id, use).slice("/media/".length);

export async function loadManifest(): Promise<projects.Manifest> {
  const response = await fetch(`${projects.LAB_MEDIA}manifest.json`);
  if (!response.ok) throw new Error("Run `npm run lab:media` first.");
  return (await response.json()) as projects.Manifest;
}

export function cutFilm(entities: Entity[]): Film {
  const cut = entities.find((entity) => entity.kind === "cut");
  if (cut?.kind !== "cut") throw new Error("No cut in these entities");
  return filmFromCut(cut, entities);
}

export const bench = {
  BufferStore,
  FilmPlayer,
  Mixer,
  VoicePool,
  buildFilm,
  cutFilm,
  labUrl,
  loadManifest,
  placedSounds,
  planPass,
  planVoices,
  projects,
  stripOf,
  withGap,
};
export type Bench = typeof bench;
