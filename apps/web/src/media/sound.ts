import { useSyncExternalStore } from "react";
import { playsAloud } from "./own-sound";

export type Playing = { id: string; paused: boolean; seconds: number; length: number };

/** One sound at a time, everywhere outside the film. Starting another stops this one. */
class Speaker {
  private element: HTMLAudioElement | null = null;
  private now: Playing | null = null;
  private frame = 0;
  private readonly listeners = new Set<() => void>();

  readonly subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  readonly current = (): Playing | null => this.now;

  /** Plays, pauses or goes on. */
  toggle(id: string, url: string): void {
    if (this.now?.id !== id) this.play(id, url);
    else if (this.element?.paused) void this.element.play().catch(() => this.stop());
    else this.element?.pause();
  }

  play(id: string, url: string, fraction = 0): void {
    this.stop();
    const element = new Audio(url);
    this.element = element;
    const update = () => this.update(id, element);
    for (const type of ["play", "pause", "seeked", "durationchange"]) element.addEventListener(type, update);
    element.addEventListener("ended", () => this.element === element && this.stop());
    element.addEventListener("error", () => this.element === element && this.stop());
    if (fraction > 0) element.addEventListener("loadedmetadata", () => this.seek(fraction), { once: true });
    this.now = { id, paused: false, seconds: 0, length: 0 };
    this.tell();
    // A browser may refuse to start a sound nobody pressed for.
    void element.play().catch(() => this.element === element && this.stop());
  }

  pause(): void {
    this.element?.pause();
  }

  seek(fraction: number): void {
    if (this.element && Number.isFinite(this.element.duration)) this.element.currentTime = fraction * this.element.duration;
  }

  stop(): void {
    cancelAnimationFrame(this.frame);
    this.element?.pause();
    this.element = null;
    if (this.now === null) return;
    this.now = null;
    this.tell();
  }

  private update(id: string, element: HTMLAudioElement): void {
    if (this.element !== element) return;
    const length = Number.isFinite(element.duration) ? element.duration : 0;
    this.now = { id, paused: element.paused, seconds: element.currentTime, length };
    this.tell();
    cancelAnimationFrame(this.frame);
    if (!element.paused) this.frame = requestAnimationFrame(() => this.update(id, element));
  }

  private tell(): void {
    for (const listener of [...this.listeners]) listener();
  }
}

export const speaker = new Speaker();
playsAloud({ isPlaying: () => speaker.current()?.paused === false, hush: () => speaker.pause() });

/** How this sound is doing, or null when it is not the one playing. */
export function usePlaying(id: string): Playing | null {
  const read = () => {
    const now = speaker.current();
    return now?.id === id ? now : null;
  };
  return useSyncExternalStore(speaker.subscribe, read, read);
}
