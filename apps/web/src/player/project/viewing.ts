import type { Film } from "../../film";
import type { FilmPlayer } from "../player";

/** He may skip a second here and there and still have seen it. */
const ENOUGH = 0.9;

/**
 * Remembers whether the director watched this version of the film, so nobody has to ask. A changed line or
 * length makes a new version. A new picture doesn't, because the joke and its timing are what he judges first.
 */
export class Viewing {
  private version = "";
  private seen = new Set<number>();

  constructor(
    private readonly player: FilmPlayer,
    private readonly name: string,
  ) {
    player.onFrame(() => this.look());
  }

  /** Whether he has seen nearly all of what plays now. */
  isDone(): boolean {
    const { film } = this.player.getState();
    if (!film || film.frames === 0) return false;
    this.open(film);
    return this.seen.size >= Math.ceil(film.frames / film.fps) * ENOUGH;
  }

  private look(): void {
    const { film, status, rate } = this.player.getState();
    if (!film || status !== "playing" || rate <= 0) return;
    this.open(film);
    const second = Math.floor(this.player.frame / film.fps);
    if (this.seen.has(second)) return;
    this.seen.add(second);
    try {
      localStorage.setItem(this.key, JSON.stringify({ version: this.version, seen: [...this.seen] }));
    } catch {
      // It lasts until the page closes.
    }
  }

  private open(film: Film): void {
    const version = versionOf(film);
    if (version === this.version) return;
    this.version = version;
    this.seen = new Set(this.saved(version));
  }

  private saved(version: string): number[] {
    try {
      const kept: unknown = JSON.parse(localStorage.getItem(this.key) ?? "null");
      if (typeof kept !== "object" || kept === null || !("version" in kept) || kept.version !== version) return [];
      return "seen" in kept && Array.isArray(kept.seen) ? kept.seen.filter((one) => typeof one === "number") : [];
    } catch {
      return [];
    }
  }

  private get key(): string {
    return `alm.watched.${this.name}`;
  }
}

const versions = new WeakMap<Film, string>();

function versionOf(film: Film): string {
  const known = versions.get(film);
  if (known) return known;
  const words = film.beats.map(({ id, at, frames, line }) => [id, at, frames, line]);
  // FNV-1a. It only has to differ when the film does.
  let hash = 0x811c9dc5;
  for (const letter of JSON.stringify([film.frames, words])) hash = Math.imul(hash ^ letter.charCodeAt(0), 0x01000193) >>> 0;
  const version = hash.toString(36);
  versions.set(film, version);
  return version;
}
