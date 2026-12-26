import jar from "./pictures/jar.webp";
import jarFace from "./pictures/jar-face.webp";
import jarLemon from "./pictures/jar-lemon.webp";
import launch from "./pictures/launch.webp";
import launchHouse from "./pictures/launch-house.webp";
import launchToaster from "./pictures/launch-toaster.webp";
import nonna from "./pictures/nonna.webp";
import nonnaArms from "./pictures/nonna-arms.webp";
import nonnaYoung from "./pictures/nonna-young.webp";
import { isCalm } from "./page.ts";

/** What can come up in each window. The first one is right, and the others say what is wrong with them. */
type Stop = { picture: string; wrong?: string };
type Reel = readonly [Stop, Stop, Stop];
export const REELS: readonly [Reel, Reel, Reel] = [
  [{ picture: nonna }, { picture: nonnaArms, wrong: "Nonna has three arms." }, { picture: nonnaYoung, wrong: "Nonna is twenty-five." }],
  [{ picture: jar }, { picture: jarLemon, wrong: "The meatball is a lemon." }, { picture: jarFace, wrong: "The meatball has a face." }],
  [{ picture: launch }, { picture: launchToaster, wrong: "The pot is a toaster." }, { picture: launchHouse, wrong: "The house took off instead." }],
];
export type Stops = readonly [number, number, number];

const GAP = 18;
/** They stop one after the other. */
const SPIN_MS = [1100, 1650, 2300] as const;
const CALM_MS = 200;

async function load(source: string): Promise<HTMLImageElement> {
  const image = new Image();
  image.src = source;
  await image.decode();
  return image;
}

/** Draws the three windows, and gives back what spins them to where they should stop. */
export async function makeReels(canvas: HTMLCanvasElement): Promise<(stops: Stops) => Promise<void>> {
  const pen = canvas.getContext("2d");
  if (!pen) throw new Error("This browser can't draw.");
  const { width, height } = canvas;
  const wide = (width - GAP * 2) / 3;
  const reels = await Promise.all(REELS.map((reel) => Promise.all(reel.map(({ picture }) => load(picture)))));
  const at = reels.map(() => 0);
  const speed = reels.map(() => 0);
  pen.imageSmoothingQuality = "high";

  function draw(): void {
    pen!.clearRect(0, 0, width, height);
    for (const [index, pictures] of reels.entries()) {
      const x = index * (wide + GAP);
      const [place = 0, fast = 0] = [at[index], speed[index]];
      pen!.save();
      pen!.beginPath();
      pen!.rect(x, 0, wide, height);
      pen!.clip();
      // The faster it goes, the more it smears.
      const ghosts = Math.min(7, 1 + Math.floor(Math.abs(fast) * 14));
      for (let ghost = 0; ghost < ghosts; ghost++) {
        pen!.globalAlpha = 1 / (ghost + 1);
        const from = place - fast * ghost * 0.13;
        const first = Math.floor(from);
        for (const step of [0, 1]) {
          const picture = pictures[(((first + step) % pictures.length) + pictures.length) % pictures.length];
          if (picture) pen!.drawImage(picture, x, (step - (from - first)) * height, wide, height);
        }
      }
      pen!.restore();
    }
  }
  draw();

  return (stops) =>
    new Promise((resolve) => {
      const from = [...at];
      const long = isCalm() ? SPIN_MS.map(() => CALM_MS) : SPIN_MS;
      const to = reels.map(({ length }, index) => {
        const whole = Math.ceil(from[index] ?? 0) + length * (isCalm() ? 1 : 5 + index * 2);
        return whole + ((((stops[index] ?? 0) - whole) % length) + length) % length;
      });
      const began = performance.now();
      const step = (now: number): void => {
        let isGoing = false;
        for (const index of at.keys()) {
          const part = Math.min(1, (now - began) / (long[index] ?? CALM_MS));
          const [start = 0, end = 0, was = 0] = [from[index], to[index], at[index]];
          // A little too far and back, as a heavy wheel stops.
          const over = part > 0.86 && part < 1 ? Math.sin(((part - 0.86) / 0.14) * Math.PI) * 0.07 : 0;
          const next = part === 1 ? end : start + (end - start) * (1 - (1 - part) ** 3) + over;
          at[index] = next;
          speed[index] = part === 1 ? 0 : next - was;
          isGoing ||= part < 1;
        }
        draw();
        if (isGoing) requestAnimationFrame(step);
        else resolve();
      };
      requestAnimationFrame(step);
    });
}
