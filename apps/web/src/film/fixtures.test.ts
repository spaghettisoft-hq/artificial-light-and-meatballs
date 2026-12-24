import { readdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { type Entity, parseEntities } from "../protocol";
import { buildFilm, type BuildOptions, type Film, filmFromCut } from ".";

/** Shared with the Rust renderer. Set UPDATE_FIXTURES=1 to rewrite, then read the diff. */
const DIR = join(import.meta.dirname, "../../../../fixtures/film");

type Fixture = {
  description: string;
  cutId?: string;
  options?: BuildOptions;
  entities: Entity[];
  film: Film;
};

function run({ cutId, options, entities }: Fixture): Film {
  if (!cutId) return buildFilm(entities, options);
  const cut = entities.find((entity) => entity.id === cutId);
  if (cut?.kind !== "cut") throw new Error("The fixture names a cut it does not hold");
  return filmFromCut(cut, entities);
}

it("never touches the DOM, because the render worker runs this code in Node", () => {
  const code = readdirSync(import.meta.dirname).filter((name) => !name.includes(".test."));
  const dom = /\b(document|window|navigator|performance)\.|\bHTML\w*Element\b/;
  const guilty = code.filter((name) => dom.test(readFileSync(join(import.meta.dirname, name), "utf8")));
  expect(guilty).toEqual([]);
});

describe.each(readdirSync(DIR).filter((name) => name.endsWith(".json")))("%s", (name) => {
  const path = join(DIR, name);
  const fixture = JSON.parse(readFileSync(path, "utf8")) as Fixture;
  const film = run(fixture);

  it("matches the shared fixture", () => {
    if (process.env.UPDATE_FIXTURES) {
      writeFileSync(path, `${JSON.stringify({ ...fixture, film }, null, 2)}\n`);
      return;
    }
    expect(JSON.parse(JSON.stringify(film))).toEqual(fixture.film);
  });

  it("holds only entities the wire contract accepts", () => {
    expect(parseEntities(fixture.entities)).toEqual(fixture.entities);
  });

  it("adds up", () => {
    const sum = (items: ReadonlyArray<{ frames: number }>): number =>
      items.reduce((total, item) => total + item.frames, 0);
    expect(sum(film.segments)).toBe(film.frames);
    expect(sum(film.scenes)).toBe(film.frames);
    let at = 0;
    for (const segment of film.segments) {
      expect(segment.at).toBe(at);
      expect(segment.frames).toBeGreaterThan(0);
      at += segment.frames;
    }
    for (const span of [...film.segments, ...film.sounds, ...film.beats, ...film.scenes]) {
      expect(Number.isInteger(span.at) && Number.isInteger(span.frames)).toBe(true);
    }
    for (const scene of film.scenes) {
      const beats = film.beats.filter((beat) => beat.sceneId === scene.id);
      if (beats.length) {
        expect(sum(beats) + beats.reduce((n, b) => n + b.gap, 0) + scene.tail).toBe(scene.frames);
      }
    }
  });

  it("never asks a file for a frame it does not have", () => {
    for (const { picture, frames } of film.segments) {
      if (picture.type !== "video") continue;
      const { frames: own, fps = film.fps } = film.media[picture.assetId] ?? {};
      if (own === undefined) continue; // Not measured yet, so nobody knows.
      const available = Math.floor((own * film.fps) / fps);
      expect(picture.in + (picture.hold ? 1 : frames)).toBeLessThanOrEqual(available);
    }
  });

  it("gives every segment and sound its own id, and every asset its facts", () => {
    for (const list of [film.segments, film.sounds]) {
      expect(new Set(list.map((item) => item.id)).size).toBe(list.length);
    }
    for (const { assetId } of film.sounds) expect(film.media[assetId]).toBeDefined();
  });
});
