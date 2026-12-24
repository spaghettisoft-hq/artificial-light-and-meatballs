/** How long the audio clock may stand still before we stop trusting it. */
const STALL_SECONDS = 0.35;

/**
 * One clock for picture and sound, in seconds.
 *
 * While audio runs this is the audio clock, smoothed: `currentTime` moves in steps
 * of up to 20 ms, so we track its offset from the wall clock instead of reading it
 * raw. With no audio (locked, or no device) the wall clock carries on without a jump.
 */
export class MasterClock {
  /** Called with the size of the jump when audio takes over from the wall clock. */
  onJump: ((seconds: number) => void) | undefined;

  private context: AudioContext | undefined;
  private offset = 0;
  private audible = false;
  private lastAudio = -1;
  private lastMoved = 0;
  private lastRead = 0;

  attach(context: AudioContext): void {
    this.context = context;
  }

  /** True while sound can really be heard, so clips are worth scheduling. */
  get running(): boolean {
    this.now();
    return this.audible;
  }

  now(): number {
    const wall = performance.now() / 1000;
    this.follow(wall);
    return wall + this.offset;
  }

  /** How long a sample takes to reach the ear. The picture waits for it. */
  get latency(): number {
    if (!this.audible || !this.context) return 0;
    const { outputLatency, baseLatency } = this.context;
    return Math.min(0.5, Math.max(0, outputLatency || baseLatency || 0));
  }

  private follow(wall: number): void {
    const { context } = this;
    if (!context || context.state !== "running") {
      this.audible = false;
      return;
    }
    const audio = context.currentTime;
    // WebKit can answer NaN in the instant a context wakes up.
    if (!Number.isFinite(audio)) return;
    if (audio !== this.lastAudio) {
      this.lastAudio = audio;
      this.lastMoved = wall;
    }
    if (audio === 0 || wall - this.lastMoved > STALL_SECONDS) {
      this.audible = false;
      return;
    }
    const seen = audio - wall;
    if (!this.audible || Math.abs(seen - this.offset) > 0.15) {
      const jump = seen - this.offset;
      this.audible = true;
      this.offset = seen;
      this.lastRead = wall;
      this.onJump?.(jump);
      return;
    }
    // `currentTime` is only ever late, so the highest reading is the true one.
    // Leak slowly downwards so two clocks that drift apart still meet.
    const leaked = this.offset - Math.min(0.002, (wall - this.lastRead) * 0.001);
    this.offset = Math.max(seen, leaked);
    this.lastRead = wall;
  }
}
