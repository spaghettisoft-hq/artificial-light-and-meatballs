import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { buildFilm, type Entity, type Film } from "../film";
import { Emitter } from "../player/emitter";
import type { FilmPlayer } from "../player/player";
import type { DataOf } from "../protocol";
import { Talk } from "./talk";

const by = { type: "owner", name: "Director" } as const;
const entity = <K extends Entity["kind"]>(kind: K, id: string, data: DataOf<K>): Entity =>
  // The kind and its data are paired by the type parameter.
  ({ id, kind, projectId: "p", rev: 1, data, deleted: false, updatedAt: "2026-12-22T00:00:00Z", updatedBy: by }) as Entity;
const project = entity("project", "p", { type: "presentation", title: "", stage: "writing", workspace: "studio", fps: 24, aspect: "16:9", archived: false });
const scene = entity("scene", "s", { order: "a0", title: "", status: "open", action: "", sound: "" });
const lines = (...ids: string[]) =>
  buildFilm([project, scene, ...ids.map((id, at) => entity("beat", id, { sceneId: "s", order: `a${at}V`, line: `Line ${id}.`, action: "", advance: { type: "cue" }, gapFrames: 0, alternates: [] }))]);

/** Plays nothing, and remembers what it was asked. */
class QuietPlayer {
  frame = 0;
  status = "waiting";
  isMuted = false;
  isAudible = false;
  readonly started: number[] = [];
  private readonly states = new Emitter<void>();
  constructor(private film: Film) {}
  readonly subscribe = this.states.on;
  readonly onFrame = () => () => undefined;
  readonly getState = () => ({ film: this.film, status: this.status });
  clearRange(): void {}
  setTrack(): void {}
  setMuted(muted: boolean): void {
    this.isMuted = muted;
  }
  play(): void {
    this.status = "playing";
  }
  pause(): void {
    this.status = "paused";
  }
  playFrom(frame: number): void {
    this.started.push(frame);
    this.frame = frame;
    this.play();
  }
  seek(frame: number): void {
    this.frame = frame;
    this.status = "paused";
    this.states.emit();
  }
  edit(film: Film, frame: number): void {
    this.film = film;
    this.frame = frame;
    this.states.emit();
  }
}

const open: Talk[] = [];
function talkOn(film: Film, role: "presenter" | "audience" = "presenter"): { talk: Talk; player: QuietPlayer } {
  const player = new QuietPlayer(film);
  const talk = new Talk(player as unknown as FilmPlayer, "p", role);
  open.push(talk);
  return { talk, player };
}
const at = (talk: Talk) => talk.click?.id;

beforeEach(() => sessionStorage.clear());
afterEach(() => {
  for (const talk of open.splice(0)) talk.close();
});

describe("a clicker", () => {
  it("goes one slide at a time, and stops at both ends", () => {
    const { talk, player } = talkOn(lines("a", "b", "c"));
    talk.back();
    expect([at(talk), player.started]).toEqual(["a", [0]]);
    for (const _ of [1, 2, 3, 4]) talk.next();
    expect([at(talk), player.started]).toEqual(["c", [0, 24, 48]]);
    talk.back();
    expect(at(talk)).toBe("b");
  });

  it("only brings the light back after a blackout", () => {
    const { talk, player } = talkOn(lines("a", "b"));
    player.seek(23);
    talk.toggleBlack();
    talk.next();
    expect([talk.getState().black, at(talk)]).toEqual([false, "a"]);
    // The slide had already come to rest, so it does not start again.
    expect(player.status).toBe("paused");
    talk.next();
    talk.toggleBlack();
    expect(player.status).toBe("paused");
    talk.toggleBlack();
    expect(player.status).toBe("playing");
  });

  it("stays on the same line when the script changes", () => {
    const { talk, player } = talkOn(lines("a", "b", "c"));
    talk.go(1);
    player.edit(lines("a", "new", "b", "c"), 48);
    expect([at(talk), talk.getState().index]).toEqual(["b", 2]);
  });
});

describe("opening a talk", () => {
  it("starts the slide that is up, unless it has come to rest", () => {
    expect(talkOn(lines("a", "b")).player.status).toBe("playing");
    const player = new QuietPlayer(lines("a", "b"));
    player.frame = 23;
    open.push(new Talk(player as unknown as FilmPlayer, "p", "presenter"));
    expect(player.started).toEqual([]);
  });

  it("comes back to his slide in the middle of a talk, whatever the address says", () => {
    const first = talkOn(lines("a", "b", "c", "d"));
    first.talk.toggleClock();
    first.talk.go(2);
    const again = talkOn(lines("a", "b", "c", "d"));
    expect(at(again.talk)).toBe("c");
    // The address was written before the last clicks.
    again.player.seek(24);
    expect(at(again.talk)).toBe("c");
    again.talk.back();
    expect(at(again.talk)).toBe("b");
  });

  it("stays where he went meanwhile when he left the room himself", () => {
    const first = talkOn(lines("a", "b", "c", "d"));
    first.talk.toggleClock();
    first.talk.go(3);
    first.talk.close();
    const player = new QuietPlayer(lines("a", "b", "c", "d"));
    player.frame = 24;
    const again = new Talk(player as unknown as FilmPlayer, "p", "presenter");
    open.push(again);
    expect(at(again)).toBe("b");
  });
});

describe("the clock", () => {
  it("starts by itself with the first click, and counts from there", () => {
    const { talk } = talkOn(lines("a", "b", "c"));
    expect(talk.clock.hasStarted).toBe(false);
    talk.next();
    expect([talk.getState().isRunning, talk.clock.from]).toEqual([true, "b"]);
    // He is on the slide he started from, so he is on time.
    expect(talk.lead(talk.pace(140))).toBe(0);
  });

  it("goes on after a reload", () => {
    vi.useFakeTimers({ now: 1_000_000 });
    const first = talkOn(lines("a", "b"));
    first.talk.toggleClock();
    vi.setSystemTime(1_090_000);
    expect(talkOn(lines("a", "b")).talk.clock.seconds).toBe(90);
    vi.useRealTimers();
  });
});

describe("the audience's window", () => {
  it("follows the presenter, whichever window has the clicker", async () => {
    const presenter = talkOn(lines("a", "b", "c", "d"));
    const audience = talkOn(lines("a", "b", "c", "d"), "audience");
    await vi.waitFor(() => expect(presenter.talk.getState().hasAudience).toBe(true));
    presenter.talk.next();
    await vi.waitFor(() => expect(at(audience.talk)).toBe("b"));
    audience.talk.next();
    await vi.waitFor(() => expect(at(presenter.talk)).toBe("c"));
    audience.talk.toggleBlack();
    await vi.waitFor(() => expect(presenter.talk.getState().black).toBe(true));
    audience.talk.close();
    await vi.waitFor(() => expect(presenter.talk.getState().hasAudience).toBe(false));
  });

  it("goes along when he jumps on the filmstrip", async () => {
    const now = vi.spyOn(Date, "now");
    now.mockReturnValue(1_000_000);
    const presenter = talkOn(lines("a", "b", "c", "d"));
    const audience = talkOn(lines("a", "b", "c", "d"), "audience");
    now.mockReturnValue(1_005_000);
    presenter.player.seek(48);
    await vi.waitFor(() => expect(at(audience.talk)).toBe("c"));
    expect(at(presenter.talk)).toBe("c");
    now.mockRestore();
  });

  it("opens where a clip stands still in the dark", async () => {
    const presenter = talkOn(lines("a", "b"));
    presenter.talk.next();
    presenter.player.frame = 24 + 12;
    presenter.talk.toggleBlack();
    const now = vi.spyOn(Date, "now").mockReturnValue(Date.now() + 30_000);
    const audience = talkOn(lines("a", "b"), "audience");
    await vi.waitFor(() => expect(audience.talk.getState().black).toBe(true));
    expect(audience.player.frame).toBe(24 + 12);
    // It hears of it again when the presenter answers twice, and still stands still.
    presenter.talk.toggleBlack();
    presenter.talk.toggleBlack();
    await vi.waitFor(() => expect(audience.talk.getState().black).toBe(true));
    expect(audience.player.status).toBe("paused");
    now.mockRestore();
  });

  it("opens on the slide that is up", async () => {
    const presenter = talkOn(lines("a", "b", "c"));
    presenter.talk.go(2);
    const audience = talkOn(lines("a", "b", "c"), "audience");
    await vi.waitFor(() => expect(at(audience.talk)).toBe("c"));
  });

  it("has the sound, once it can make any", async () => {
    const presenter = talkOn(lines("a", "b"));
    const audience = talkOn(lines("a", "b"), "audience");
    await vi.waitFor(() => expect(presenter.talk.getState().hasAudience).toBe(true));
    expect(presenter.player.isMuted).toBe(false);
    // A slide that plays there proves nothing. Only sound that comes out does.
    presenter.talk.next();
    await vi.waitFor(() => expect(at(audience.talk)).toBe("b"));
    expect(presenter.player.isMuted).toBe(false);
    audience.player.isAudible = true;
    audience.talk.checkSound();
    await vi.waitFor(() => expect(presenter.player.isMuted).toBe(true));
    audience.talk.close();
    await vi.waitFor(() => expect(presenter.player.isMuted).toBe(false));
  });
});
