/** Round things that fall and lie on each other. Enough physics for a plate of meatballs, and no more. */
export type Ball = { x: number; y: number; wasX: number; wasY: number; turn: number; plate: number };
/** The left, right and bottom edge of a plate. */
export type Edges = { left: number; right: number; bottom: number };

/** How big they may be, so that `most` of them fit in a box, with some room above them. They fill about three quarters of what they lie in. */
export const radiusFor = (width: number, height: number, most: number): number => Math.min(16, Math.sqrt((width * height * 0.72) / (most * Math.PI)));

const PASSES = 7;
const FALL = 0.62;
const HOLD = 0.985;
const FASTEST = 26;

export class Pile {
  readonly balls: Ball[] = [];
  /** How long nothing has moved, in steps. Then there is nothing to work out. */
  private quiet = 0;
  readonly radius: number;
  private readonly edgesOf: (plate: number) => Edges;

  constructor(radius: number, edgesOf: (plate: number) => Edges) {
    this.radius = radius;
    this.edgesOf = edgesOf;
  }

  drop(plate: number, x: number, y = -this.radius * 2): void {
    this.balls.push({ x, y, wasX: x - (Math.random() - 0.5) * 3, wasY: y - 5, turn: Math.random() * 6, plate });
    this.quiet = 0;
  }

  /** Takes the one that lies highest. */
  take(plate: number): void {
    let [top, index] = [Number.POSITIVE_INFINITY, -1];
    for (const [at, ball] of this.balls.entries()) if (ball.plate === plate && ball.y < top) [top, index] = [ball.y, at];
    if (index >= 0) this.balls.splice(index, 1);
    this.quiet = 0;
  }

  wake(): void {
    this.quiet = 0;
  }

  step(): void {
    if (this.quiet > 90) return;
    for (const ball of this.balls) {
      const [across, down] = [(ball.x - ball.wasX) * HOLD, (ball.y - ball.wasY) * HOLD + FALL];
      [ball.wasX, ball.wasY] = [ball.x, ball.y];
      ball.x += Math.max(-FASTEST, Math.min(FASTEST, across));
      ball.y += Math.min(FASTEST, down);
      ball.turn += across * 0.05;
    }
    for (let pass = 0; pass < PASSES; pass++) {
      this.push();
      for (const ball of this.balls) {
        const { left, right, bottom } = this.edgesOf(ball.plate);
        ball.x = Math.max(left + this.radius, Math.min(right - this.radius, ball.x));
        if (ball.y <= bottom - this.radius) continue;
        ball.y = bottom - this.radius;
        ball.wasX = ball.x - (ball.x - ball.wasX) * 0.8;
      }
    }
    let fastest = 0;
    for (const ball of this.balls) {
      const moved = Math.hypot(ball.x - ball.wasX, ball.y - ball.wasY);
      fastest = Math.max(fastest, moved);
      if (moved < 0.09) [ball.wasX, ball.wasY] = [ball.x, ball.y];
    }
    this.quiet = fastest < 0.7 ? this.quiet + 1 : 0;
  }

  /** Two that overlap each give way by half. A grid finds who is near, so three hundred of them stay cheap. */
  private push(): void {
    const size = this.radius * 2.02;
    const cellOf = (x: number, y: number): string => `${Math.floor(x / size)},${Math.floor(y / size)}`;
    const grid = new Map<string, Ball[]>();
    for (const ball of this.balls) {
      const key = cellOf(ball.x, ball.y);
      const cell = grid.get(key);
      if (cell) cell.push(ball);
      else grid.set(key, [ball]);
    }
    for (const one of this.balls) {
      for (const dx of [-1, 0, 1]) {
        for (const dy of [-1, 0, 1]) {
          for (const other of grid.get(cellOf(one.x + dx * size, one.y + dy * size)) ?? []) {
            if (other === one || other.plate !== one.plate) continue;
            const [x, y] = [other.x - one.x, other.y - one.y];
            const apart = Math.hypot(x, y);
            if (apart >= this.radius * 2 || apart < 0.01) continue;
            const by = ((this.radius * 2 - apart) * 0.225) / apart;
            one.x -= x * by;
            one.y -= y * by;
            other.x += x * by;
            other.y += y * by;
          }
        }
      }
    }
  }
}
