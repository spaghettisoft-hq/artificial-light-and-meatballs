import * as z from "zod/mini";
import type { DataOf } from "../../../web/src/protocol/index.ts";

/** What else a line of his had, such as a click, a pause or a recording. It stays with the line. */
export type Kept = Partial<Omit<DataOf<"beat">, "sceneId" | "order" | "speaker" | "line" | "action">>;

/** Everybody in a script whom nobody in the cast answers to, so they look the same in every scene. */
const looks = z.array(z.object({ name: z.string(), look: z.string(), clothes: z.string(), isReal: z.boolean() }));
export type Look = z.infer<typeof looks>[number];

/** Every place that the film doesn't have yet, so a room is the same room in every scene. */
const places = z.array(z.object({ name: z.string(), look: z.string(), seating: z.string() }));
export type Place = z.infer<typeof places>[number];

/** What every script says about its pictures: what the whole film looks like, if nothing says so yet, and who and where is new. */
export const pictures = { filmLook: z.string(), looks, places };
export type Pictures = { filmLook: string; looks: readonly Look[]; places: readonly Place[] };

/** What every scene says about its first shot: where it is, how we see it, and everybody in the picture. */
export const firstShot = { place: z.string(), camera: z.string(), who: z.array(z.string()) };

/** A scene an agent handed in, with the director's own words already back in it. Times are in seconds. */
export type WrittenScene = {
  title: string;
  action: string;
  sound: string;
  place: string;
  camera: string;
  who: string[];
  beats: { speaker: string; line: string; action: string; pause: number; seconds: number; kept?: Kept }[];
  /** The other ways it could go, and which one this is. */
  ways?: NonNullable<DataOf<"scene">["ways"]>;
  way?: NonNullable<DataOf<"scene">["way"]>;
};
