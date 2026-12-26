import meatball from "../../web/src/art/projectionist-meat.webp";
import { billFor, usd } from "./money.ts";
import { everyFrame, find, isCalm, isNear, whenSeen } from "./page.ts";
import { Pile, radiusFor } from "./pile.ts";

/** Where the second plate begins, as a part of the width. style.css puts its price there. */
const SPLIT = 0.66;
const PLATE = 16;

/** The bill for both ways, with one meatball for each dollar. They are as big as the largest bill leaves room for. */
export async function startPlates(): Promise<void> {
  const canvas = find<HTMLCanvasElement>("#plates");
  const pen = canvas.getContext("2d");
  if (!pen) return;
  const sprite = new Image();
  sprite.src = meatball;
  await sprite.decode();

  const edgesOf = (plate: number) => ({
    left: plate === 0 ? 4 : canvas.clientWidth * SPLIT,
    right: plate === 0 ? canvas.clientWidth * (SPLIT - 0.02) - 14 : canvas.clientWidth - 4,
    bottom: canvas.clientHeight - PLATE,
  });
  const wanted = [0, 0];
  let isServed = false;
  let frame = 0;

  const [seconds, tries] = [find<HTMLInputElement>("#seconds"), find<HTMLInputElement>("#tries")];
  const most = Math.round(billFor(Number(seconds.max), Number(tries.max), __CLIP_CENTS__).straight.cents / 100);
  function setTable(): Pile {
    const { left, right, bottom } = edgesOf(0);
    return new Pile(radiusFor(right - left, bottom, most), edgesOf);
  }
  let pile = setTable();

  function count(): void {
    const { shots, straight, rough, times } = billFor(seconds.valueAsNumber, tries.valueAsNumber, __CLIP_CENTS__);
    [wanted[0], wanted[1]] = [Math.round(straight.cents / 100), Math.round(rough.cents / 100)];
    find("#seconds-says").textContent = `${seconds.value} seconds, ${shots} shots`;
    find("#tries-says").textContent = tries.value;
    find("#straight").textContent = usd(straight.cents);
    find("#rough").textContent = usd(rough.cents);
    find("#straight-clips").textContent = `${straight.clips} clips bought`;
    find("#rough-clips").textContent = `${rough.clips} clips bought`;
    find("#times").textContent = times > 1 ? `${times.toFixed(1)}× less` : "Straight wins";
  }
  for (const dial of [seconds, tries]) dial.addEventListener("input", count);
  count();

  /** One step towards what the dials say. The big plate fills faster, so both are done at about the same time. */
  function serve(plate: number): void {
    const have = pile.balls.reduce((sum, ball) => sum + (ball.plate === plate ? 1 : 0), 0);
    const want = wanted[plate] ?? 0;
    const { left, right } = edgesOf(plate);
    if (have < want && frame % (plate === 0 ? 2 : 8) === 0) pile.drop(plate, left + pile.radius * 1.5 + Math.random() * (right - left - pile.radius * 3));
    for (let more = Math.min(6, have - want); more > 0; more--) pile.take(plate);
  }

  function draw(): void {
    const sharp = Math.min(2, devicePixelRatio);
    const [width, height] = [Math.round(canvas.clientWidth * sharp), Math.round(canvas.clientHeight * sharp)];
    if (canvas.width !== width || canvas.height !== height) {
      [canvas.width, canvas.height] = [width, height];
      // Another width has room for others.
      pile = setTable();
    }
    pen!.setTransform(sharp, 0, 0, sharp, 0, 0);
    pen!.clearRect(0, 0, width, height);
    const half = pile.radius * 1.09;
    for (const { x, y, turn } of pile.balls) {
      pen!.save();
      pen!.translate(x, y);
      pen!.rotate(turn);
      pen!.drawImage(sprite, -half, -half, half * 2, half * 2);
      pen!.restore();
    }
    const colors = getComputedStyle(canvas);
    for (const plate of [0, 1]) {
      const { left, right, bottom } = edgesOf(plate);
      pen!.fillStyle = colors.getPropertyValue("--plate");
      pen!.beginPath();
      pen!.roundRect(left - 4, bottom + 2, right - left + 8, 5, 3);
      pen!.fill();
      pen!.fillStyle = colors.getPropertyValue("--plate-foot");
      pen!.beginPath();
      pen!.roundRect(left + (right - left) * 0.2, bottom + 8, (right - left) * 0.6, 4, 2);
      pen!.fill();
    }
  }

  whenSeen(canvas, (isSeen) => {
    isServed ||= isSeen;
  });
  everyFrame(() => {
    if (!isNear(canvas)) return;
    // Whoever asked for less motion gets the plate as it ends up, soon after.
    for (let steps = isCalm() ? 24 : 1; steps > 0; steps--) {
      frame += 1;
      if (isServed) for (const plate of [0, 1]) serve(plate);
      pile.step();
    }
    draw();
  });
}
