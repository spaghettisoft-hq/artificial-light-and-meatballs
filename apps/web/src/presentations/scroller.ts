import { cssSprings, prefersReducedMotion } from "../motion";

/** The line he reads sits this far down the screen, near the lens. */
export const READING_LINE = 0.32;

/**
 * Moves the words past the reading line. It writes to the element directly, because a click has to be
 * seen at once and a rolling page moves on every frame.
 */
export class Scroller {
  private blocks: HTMLElement[] = [];
  private index = 0;
  /** How far he has pushed the words by hand, or they have rolled, since the slide came up. */
  private offset = 0;
  private raf = 0;
  private last = 0;
  /** Pixels in a second. Zero stands still. */
  private speed = 0;

  constructor(
    private readonly page: HTMLElement,
    private readonly words: HTMLElement,
  ) {}

  /** Call it when the words have changed. */
  setBlocks(): void {
    this.blocks = [...this.words.querySelectorAll<HTMLElement>("[data-click]")];
    this.mark();
    this.place(false);
  }

  show(index: number): void {
    if (index === this.index) return;
    this.index = index;
    this.offset = 0;
    this.mark();
    this.place(true);
  }

  /** Moves the words by hand. Down reads on. */
  push(pixels: number, glides = true): void {
    const first = this.blocks[0];
    const last = this.blocks.at(-1);
    const here = this.blocks[this.index];
    if (!first || !last || !here) return;
    const wanted = here.offsetTop + this.offset + pixels;
    this.offset = Math.min(last.offsetTop + last.offsetHeight, Math.max(first.offsetTop, wanted)) - here.offsetTop;
    this.place(glides);
  }

  get lineHeight(): number {
    return Number.parseFloat(getComputedStyle(this.words).lineHeight) || 60;
  }

  /** Rolls through the words of the slide in `seconds`, and waits at their end for his click. */
  roll(seconds: number | null): void {
    const height = this.blocks[this.index]?.offsetHeight ?? 0;
    this.speed = seconds ? Math.max(0, height - this.lineHeight) / seconds : 0;
    if (this.speed === 0) {
      cancelAnimationFrame(this.raf);
      this.raf = 0;
      return;
    }
    if (this.raf) return;
    this.last = performance.now();
    const tick = (now: number): void => {
      this.raf = requestAnimationFrame(tick);
      const passed = Math.min(0.1, (now - this.last) / 1000);
      this.last = now;
      const end = (this.blocks[this.index]?.offsetHeight ?? 0) - this.lineHeight;
      if (this.offset >= end || this.isGliding) return;
      this.offset = Math.min(end, this.offset + this.speed * passed);
      this.place(false);
    };
    this.raf = requestAnimationFrame(tick);
  }

  dispose(): void {
    cancelAnimationFrame(this.raf);
  }

  /** The glide to a new slide finishes before the words roll on. */
  private glideUntil = 0;
  private get isGliding(): boolean {
    return performance.now() < this.glideUntil;
  }

  private mark(): void {
    this.blocks.forEach((block, at) => {
      const place = at === this.index ? "now" : at < this.index ? "said" : "next";
      if (block.dataset.click !== place) block.dataset.click = place;
    });
  }

  private place(glides: boolean): void {
    const here = this.blocks[this.index];
    if (!here) return;
    const isSmooth = glides && !prefersReducedMotion();
    const { css, duration } = cssSprings.glide;
    this.glideUntil = isSmooth ? performance.now() + duration : 0;
    this.words.style.transition = isSmooth ? `transform ${css}` : "none";
    const y = this.page.clientHeight * READING_LINE - here.offsetTop - this.offset;
    this.words.style.transform = `translate3d(0, ${y.toFixed(2)}px, 0)`;
  }
}
