import type { FilmPlayer } from "../../player";
import type { Edit } from "../edit/shots";

/** He may miss a second here and there and still have heard it. */
const ENOUGH = 0.95;
const KEY = "alm.heard";

/** Everything that decides what a cut sounds like. A new word on a card is not in it. */
const soundOf = ({ mix, sections }: Edit): string =>
  JSON.stringify([mix, sections.reduce((sum, { frames }) => sum + frames, 0), sections.filter((section) => section.type === "clip" && !section.muted)]);

/** Which seconds of a mix he has listened to, at normal speed and with the sound on. */
export class Heard {
  private sound = "";
  private seconds = new Set<number>();
  private readonly listeners = new Set<() => void>();

  constructor(
    private readonly player: FilmPlayer,
    private readonly read: () => Edit | undefined,
  ) {}

  /** Starts listening along. Returns the way to stop. */
  readonly start = (): (() => void) => this.player.onFrame(() => this.listen());

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  /** From 0 to 1, in whole hundredths. */
  readonly share = (): number => {
    this.open();
    const { film } = this.player.getState();
    const all = film ? Math.max(1, Math.floor(film.frames / film.fps)) : 1;
    const share = this.seconds.size / all;
    return share >= ENOUGH ? 1 : Math.floor(share * 100) / 100;
  };

  private listen(): void {
    const { film, status, rate, muted, volume, tracks } = this.player.getState();
    const isWhole = ![...tracks.values()].some(({ solo, muted: off }) => solo || off);
    if (!film || status !== "playing" || rate !== 1 || muted || volume === 0 || !isWhole) return;
    this.open();
    const second = Math.floor(this.player.frame / film.fps);
    if (this.seconds.has(second)) return;
    this.seconds.add(second);
    try {
      localStorage.setItem(KEY, JSON.stringify([hash(this.sound), ...this.seconds]));
    } catch {
      // It lasts until the page closes.
    }
    for (const listener of [...this.listeners]) listener();
  }

  /** Starts over when the mix is another one. */
  private open(): void {
    const edit = this.read();
    const sound = edit ? soundOf(edit) : "";
    if (sound === this.sound) return;
    this.sound = sound;
    this.seconds = new Set(kept(hash(sound)));
  }
}

function kept(sound: number): number[] {
  try {
    const saved: unknown = JSON.parse(localStorage.getItem(KEY) ?? "null");
    if (!Array.isArray(saved) || saved[0] !== sound) return [];
    return saved.slice(1).filter((each) => typeof each === "number");
  } catch {
    return [];
  }
}

const hash = (text: string): number => {
  let value = 0;
  for (let at = 0; at < text.length; at++) value = (Math.imul(value, 31) + text.charCodeAt(at)) | 0;
  return value;
};
