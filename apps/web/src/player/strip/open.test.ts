import { afterEach, describe, expect, it, vi } from "vitest";
import type { Film } from "../../film";
import { FilmPlayer } from "../player";
import { StripController } from "./controller";

const SCENE = 200;

function filmOf(scenes: number): Film {
  return {
    id: "film", fps: 24, width: 1920, height: 1080, frames: Math.max(1, scenes) * SCENE,
    segments: [], overlays: [], sounds: [], tracks: [], scores: [], activeScoreId: null, duckDb: -20, ducks: [], captions: [], cues: [],
    scenes: Array.from({ length: scenes }, (_, index) => ({ id: `s${index}`, at: index * SCENE, frames: SCENE, number: index + 1, title: "" })) as Film["scenes"],
    beats: [], shots: [], media: {},
  };
}

function mount(width: number) {
  const root = document.createElement("div");
  Object.defineProperty(root, "clientWidth", { value: width });
  const parts = { root, canvas: document.createElement("canvas"), playhead: document.createElement("div"), notch: document.createElement("div") };
  return new StripController(new FilmPlayer(), parts, () => "", { onHover: () => undefined, onView: () => undefined });
}

describe("the strip under a thumb", () => {
  afterEach(() => vi.unstubAllGlobals());

  it("opens with scenes wide enough to touch, even when they arrive after the film does", () => {
    vi.stubGlobal("matchMedia", (media: string) => Object.assign(new EventTarget(), { matches: media === "(pointer: coarse)" }));
    const strip = mount(378);
    strip.setFilm(filmOf(0));
    strip.setFilm(filmOf(15));
    expect(strip.view.centered).toBe(true);
    expect(SCENE * strip.view.scale).toBeGreaterThan(70);
    strip.dispose();
  });

  it("leaves a film that fits alone after he zooms it, however many scenes come later", () => {
    vi.stubGlobal("matchMedia", (media: string) => Object.assign(new EventTarget(), { matches: media === "(pointer: coarse)" }));
    const strip = mount(500);
    strip.setFilm(filmOf(6));
    expect(strip.view.fitted).toBe(true);
    strip.zoomBy(2);
    strip.view.jump();
    const { scale } = strip.view;
    strip.setFilm(filmOf(8));
    strip.view.jump();
    expect(strip.view.centered).toBe(false);
    expect(strip.view.scale).toBeCloseTo(scale);
    strip.dispose();
  });

  it("keeps the zoom he chose when the film changes", () => {
    vi.stubGlobal("matchMedia", (media: string) => Object.assign(new EventTarget(), { matches: media === "(pointer: coarse)" }));
    const strip = mount(378);
    strip.setFilm(filmOf(15));
    strip.view.zoomTo(1.5, 189);
    strip.view.jump();
    strip.setFilm(filmOf(16));
    strip.view.jump();
    expect(strip.view.scale).toBeCloseTo(1.5);
    strip.dispose();
  });
});

describe("a film that gets shorter", () => {
  const widthOf = ({ view }: StripController, scenes: number) => scenes * SCENE * view.scale;

  it("still fills the strip", () => {
    const strip = mount(500);
    strip.setFilm(filmOf(12));
    strip.setFilm(filmOf(3));
    strip.view.jump();
    expect(widthOf(strip, 3)).toBeGreaterThan(480);
    strip.dispose();
  });

  it("fills it after he zoomed in too, and fits from then on", () => {
    const strip = mount(500);
    strip.setFilm(filmOf(12));
    strip.zoomBy(2);
    strip.view.jump();
    strip.setFilm(filmOf(3));
    strip.view.jump();
    expect(widthOf(strip, 3)).toBeGreaterThan(480);
    strip.setFilm(filmOf(6));
    strip.view.jump();
    expect(widthOf(strip, 6)).toBeLessThan(500);
    strip.dispose();
  });
});
