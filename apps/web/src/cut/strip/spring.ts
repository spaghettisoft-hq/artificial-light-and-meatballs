/** Stiff enough to feel like a click into place, and loose enough to go a little past it. */
const STIFFNESS = 520;
const DAMPING = 28;
const STEP = 1 / 240;

/** One number on its way back to zero. */
export class Spring {
  private velocity = 0;

  constructor(public value: number) {}

  /** Moves on, and says whether it is still going. */
  tick(seconds: number): boolean {
    for (let left = seconds; left > 0; left -= STEP) {
      const step = Math.min(left, STEP);
      this.velocity += (-STIFFNESS * this.value - DAMPING * this.velocity) * step;
      this.value += this.velocity * step;
    }
    if (Math.abs(this.value) > 0.1 || Math.abs(this.velocity) > 4) return true;
    this.value = 0;
    return false;
  }
}
