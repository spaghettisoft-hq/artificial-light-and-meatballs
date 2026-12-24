import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import type { Film } from "../../film";
import { FilmPlayer } from "../player";
import type { GapChange } from "../trim";
import { StripController } from "./controller";

const FRAMES = 2400;
const film = {
  id: "film",
  fps: 24,
  width: 1920,
  height: 1080,
  frames: FRAMES,
  segments: [{ id: "a", at: 0, frames: FRAMES, picture: { type: "card", template: "line", text: {} } }],
  overlays: [],
  sounds: [],
  tracks: [],
  scores: [],
  activeScoreId: null,
  duckDb: 0,
  ducks: [],
  captions: [],
  cues: [],
  scenes: [{ id: "s", number: 1, title: "", status: "open", at: 0, frames: FRAMES, tail: 0 }],
  beats: [
    { id: "b1", sceneId: "s", at: 0, frames: 1200, gap: 0, line: "One" },
    { id: "b2", sceneId: "s", at: 1200, frames: 1200, gap: 0, line: "Two" },
  ],
  shots: [],
  media: {},
} as Film;

const PICTURES = 50;
const TIMING = 100;
let player: FilmPlayer;
let root: HTMLDivElement;
let strip: StripController;
let changes: GapChange[];

beforeEach(() => {
  root = document.createElement("div");
  Object.defineProperty(root, "clientWidth", { value: 1000 });
  document.body.append(root);
  player = new FilmPlayer();
  player.setFilm(film);
  changes = [];
  const parts = {
    root,
    canvas: document.createElement("canvas"),
    playhead: document.createElement("div"),
    notch: document.createElement("div"),
  };
  strip = new StripController(player, parts, () => "", {
    onGap: (change) => changes.push(change),
    onHover: () => undefined,
    onView: () => undefined,
  });
  strip.setFilm(film);
});
afterEach(() => {
  strip.dispose();
  player.dispose();
  root.remove();
});

function pointer(type: string, id: number, x: number, y: number, pointerType = "mouse"): void {
  const event = new MouseEvent(type, { clientX: x, clientY: y, button: 0, bubbles: true });
  root.dispatchEvent(Object.assign(event, { pointerId: id, pointerType }));
}
/** Longer than it takes to lift something. */
const HOLD = 400;
const wait = (ms: number): Promise<void> => new Promise((done) => setTimeout(done, ms));

describe("holding a scrub at the edge of the strip", () => {
  it("keeps rolling while the hand keeps still, and stops when it lets go", async () => {
    strip.view.zoomTo(4, 0);
    strip.view.jump();
    pointer("pointerdown", 1, 500, PICTURES);
    pointer("pointermove", 1, 990, PICTURES);
    const from = strip.view.scroll;
    await vi.waitFor(() => expect(strip.view.scroll).toBeGreaterThan(from + 40));
    pointer("pointerup", 1, 990, PICTURES);
    await vi.waitFor(async () => {
      const rest = strip.view.scroll;
      await wait(150);
      expect(strip.view.scroll).toBe(rest);
    });
  });
});

describe("a thumb on the space between two lines", () => {
  beforeEach(() => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0 } as DOMRect);
  });
  afterEach(() => vi.restoreAllMocks());

  it("scrubs when it moves at once, and leaves the timing alone", () => {
    const seam = strip.toX(1200);
    pointer("pointerdown", 1, seam, TIMING, "touch");
    for (let x = 1; x <= 60; x++) pointer("pointermove", 1, seam + x, TIMING, "touch");
    const { frame } = player;
    pointer("pointerup", 1, seam + 60, TIMING, "touch");
    expect(changes).toEqual([]);
    expect(frame).toBeGreaterThan(1200);
  });

  it("takes the pause when it holds still first", async () => {
    const seam = strip.toX(1200);
    pointer("pointerdown", 1, seam, TIMING, "touch");
    await wait(HOLD);
    for (let x = 1; x <= 60; x++) pointer("pointermove", 1, seam + x, TIMING, "touch");
    pointer("pointerup", 1, seam + 60, TIMING, "touch");
    expect(changes.at(-1)).toMatchObject({ beatId: "b2", done: true });
  });
});

describe("a second finger during a pause drag", () => {
  it("saves the pause that is on screen, and does not start the film under the pinch", async () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0 } as DOMRect);
    const seam = strip.toX(1200);
    pointer("pointerdown", 1, seam, TIMING, "touch");
    await wait(HOLD);
    for (let x = 1; x <= 60; x++) pointer("pointermove", 1, seam + x, TIMING, "touch");
    const shown = changes.at(-1);
    expect(shown).toMatchObject({ beatId: "b2", done: false });
    const held = player.frame;
    const replay = vi.spyOn(player, "playFrom");
    pointer("pointerdown", 2, seam + 200, TIMING, "touch");
    // The picture under the fingers stays where it was. A replay would have moved it back two seconds.
    expect(replay).not.toHaveBeenCalled();
    expect(player.frame).toBe(held);
    expect(changes.at(-1)).toEqual({ ...shown, done: true });
    expect(player.getState().status).toBe("paused");
    const saved = changes.length;
    pointer("pointermove", 2, seam + 260, TIMING, "touch");
    pointer("pointerup", 2, seam + 260, TIMING, "touch");
    pointer("pointerup", 1, seam + 60, TIMING, "touch");
    expect(changes).toHaveLength(saved);
    vi.restoreAllMocks();
  });
});

describe("lifting one finger of a pinch", () => {
  it("leaves the zoom and the frame alone until both are up, and a new finger pinches on from there", () => {
    vi.spyOn(HTMLElement.prototype, "getBoundingClientRect").mockReturnValue({ left: 0, top: 0 } as DOMRect);
    const { view } = strip;
    view.centered = true;
    pointer("pointerdown", 1, 400, PICTURES, "touch");
    pointer("pointerdown", 2, 500, PICTURES, "touch");
    pointer("pointermove", 2, 700, PICTURES, "touch");
    const { scale } = view;
    const { frame } = player;
    pointer("pointerup", 2, 700, PICTURES, "touch");
    pointer("pointermove", 1, 401, PICTURES, "touch");
    expect(view.scale).toBe(scale);
    expect(player.frame).toBe(frame);
    pointer("pointerdown", 2, 501, PICTURES, "touch");
    pointer("pointermove", 2, 601, PICTURES, "touch");
    expect(view.scale).toBeCloseTo(scale * 2);
    pointer("pointerup", 1, 401, PICTURES, "touch");
    pointer("pointerup", 2, 601, PICTURES, "touch");
    vi.restoreAllMocks();
  });
});
