import assert from "node:assert/strict";
import { it } from "node:test";
import { Pile, radiusFor } from "./pile.ts";

const EDGES = [{ left: 0, right: 300, bottom: 400 }, { left: 320, right: 500, bottom: 400 }] as const;

it("keeps every ball on its own plate, and lets them come to rest", () => {
  const pile = new Pile(16, (plate) => EDGES[plate === 0 ? 0 : 1]);
  for (let step = 0; step < 900; step++) {
    if (step < 160 && step % 2 === 0) pile.drop(step % 8 === 0 ? 1 : 0, step % 8 === 0 ? 400 : 60 + step);
    pile.step();
  }
  assert.equal(pile.balls.length, 80);
  for (const { x, y, plate } of pile.balls) {
    const { left, right, bottom } = EDGES[plate === 0 ? 0 : 1];
    assert.ok(x >= left + 15.9 && x <= right - 15.9 && y <= bottom - 15.9 && y > 0, `${x}, ${y} on ${plate}`);
  }
  // Nearly none of them inside another.
  const inside = pile.balls.filter((one) => pile.balls.some((other) => other !== one && other.plate === one.plate && Math.hypot(one.x - other.x, one.y - other.y) < 26));
  assert.ok(inside.length < 4, `${inside.length} overlap`);
});

it("takes the highest one from the plate that was asked for", () => {
  const pile = new Pile(10, () => EDGES[0]);
  pile.drop(0, 50, 100);
  pile.drop(1, 50, 20);
  pile.drop(0, 50, 60);
  pile.take(0);
  assert.deepEqual(pile.balls.map(({ y }) => y), [100, 20]);
  pile.take(3);
  assert.equal(pile.balls.length, 2);
});

it("has room for the largest bill, on a phone and on a wide screen", () => {
  for (const [width, bottom] of [[210, 384], [350, 384], [860, 364]] as const) {
    const pile = new Pile(radiusFor(width, bottom, 340), () => ({ left: 0, right: width, bottom }));
    for (let step = 0; step < 1400; step++) {
      if (pile.balls.length < 340 && step % 2 === 0) pile.drop(0, pile.radius * 1.5 + ((step * 37) % (width - pile.radius * 3)));
      pile.step();
    }
    const top = Math.min(...pile.balls.map(({ y }) => y - pile.radius));
    assert.ok(top > 0, `The highest of ${pile.balls.length} is at ${top} on a plate ${width} wide.`);
  }
});
