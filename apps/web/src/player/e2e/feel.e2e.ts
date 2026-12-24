import { expect, type Page, test, visit } from "./browser";
import { report } from "./probe";

/*
 * How the strip moves, measured on every display frame while a real pointer works it.
 */

async function open(page: Page, view = "demo"): Promise<{ x: number; y: number; width: number }> {
  page.on("pageerror", (error) => test.info().errors.push({ message: `The page threw: ${error.stack}` }));
  await visit(page, `/player-lab.html?view=${view}`, () => window.lab?.film !== undefined && window.lab.player.stats.loading === 0);
  await page.waitForTimeout(500);
  const box = await page.locator(".alm-strip").boundingBox();
  if (!box) throw new Error("no strip");
  return box;
}

type Sample = { time: number; pointer: number; edge: number; playhead: number; frame: number; scale: number; under: number };

/** Records where everything is drawn, once a display frame, until `stopRecording`. */
async function record(page: Page, beatId: string): Promise<void> {
  await page.evaluate((id) => {
    const root = document.querySelector(".alm-strip");
    const strip = root && window.bench.stripOf(root);
    if (!root || !strip) throw new Error("no strip");
    const left = root.getBoundingClientRect().left;
    const samples: Sample[] = [];
    let pointer = 0;
    root.addEventListener("pointermove", (event) => {
      pointer = (event as PointerEvent).clientX - left;
    });
    const state = window as unknown as { samples: Sample[]; recording: boolean };
    state.samples = samples;
    state.recording = true;
    const tick = (time: number): void => {
      const beat = window.lab?.film.beats.find((one) => one.id === id);
      const { x, frame } = strip.playheadAt;
      samples.push({
        time,
        pointer,
        edge: beat ? strip.toX(beat.at) : 0,
        playhead: x,
        frame,
        scale: strip.view.scale,
        under: strip.view.toFrame(pointer),
      });
      if (state.recording) requestAnimationFrame(tick);
    };
    requestAnimationFrame(tick);
  }, beatId);
}

function stopRecording(page: Page): Promise<Sample[]> {
  return page.evaluate(() => {
    const state = window as unknown as { samples: Sample[]; recording: boolean };
    state.recording = false;
    return state.samples;
  });
}

const steps = (values: number[]): number[] => values.slice(1).map((value, i) => value - (values[i] ?? 0));
const worst = (values: number[]): number => Math.round(Math.max(0, ...values.map(Math.abs)) * 10) / 10;

test("a grabbed pause stays in the hand and slides, not ticks", async ({ page, browserName }) => {
  const box = await open(page);
  const seam = await page.evaluate(() => {
    const root = document.querySelector(".alm-strip");
    const strip = root && window.bench.stripOf(root);
    const beat = window.lab?.film.beats.find((one) => one.id === "beat-3-2");
    return strip && beat ? strip.toX(beat.at) : 0;
  });
  const y = box.y + 96;
  await page.mouse.move(box.x + seam - 1, y);
  await page.mouse.down();
  // Let the strip lean in, then measure a slow drag with Alt, which turns the notches off.
  await page.mouse.move(box.x + seam + 6, y, { steps: 4 });
  await page.waitForTimeout(400);
  await page.keyboard.down("Alt");
  await record(page, "beat-3-2");
  for (let step = 0; step < 90; step++) {
    await page.mouse.move(box.x + seam + 6 + step, y);
    await page.waitForTimeout(8);
  }
  const free = (await stopRecording(page)).slice(3);
  await page.keyboard.up("Alt");
  await record(page, "beat-3-2");
  for (let step = 0; step < 90; step++) {
    await page.mouse.move(box.x + seam + 96 + step, y);
    await page.waitForTimeout(8);
  }
  const notched = (await stopRecording(page)).slice(3);
  await page.mouse.up();
  const apart = free.map(({ edge, pointer }) => edge - pointer);
  const numbers = {
    slipPx: worst(apart.map((one) => one - (apart[0] ?? 0))),
    // Whole frames are 3 px apart here. Smaller steps mean it slides between them.
    edgeStepPx: worst(steps(free.map(({ edge }) => edge))),
    pointerStepPx: worst(steps(free.map(({ pointer }) => pointer))),
    notchPullPx: worst(notched.map(({ edge, pointer }) => edge - pointer)),
    notchStepPx: worst(steps(notched.map(({ edge }) => edge))),
  };
  report(browserName, "pause drag feel", numbers);
  expect(numbers.slipPx).toBeLessThan(numbers.pointerStepPx + 2.5);
  expect(numbers.edgeStepPx).toBeLessThan(numbers.pointerStepPx + 1.5);
  // A notch holds, but never jumps further than its own reach in one display frame.
  expect(numbers.notchStepPx).toBeLessThan(9);
});

test("zoom keeps what is under the pointer under the pointer", async ({ page, browserName }) => {
  const box = await open(page, "hundred");
  await page.mouse.move(box.x + 600, box.y + 50);
  await record(page, "");
  await page.mouse.move(box.x + 601, box.y + 50);
  await page.keyboard.down("Meta");
  for (let step = 0; step < 24; step++) {
    await page.mouse.wheel(0, -90);
    await page.waitForTimeout(12);
  }
  await page.keyboard.up("Meta");
  await page.waitForTimeout(500);
  const samples = (await stopRecording(page)).filter(({ pointer }) => pointer > 0);
  const first = samples[0]?.under ?? 0;
  const slip = samples.map(({ under, scale }) => (under - first) * scale);
  const scales = samples.map(({ scale }) => scale);
  const zoomed = (scales.at(-1) ?? 1) / (scales[0] ?? 1);
  report(browserName, "zoom anchor", { times: Math.round(zoomed), slipPx: worst(slip) });
  expect(zoomed).toBeGreaterThan(5);
  expect(worst(slip)).toBeLessThan(1.5);
  expect(steps(scales).every((step) => step >= -1e-9)).toBe(true);
});

test("a flick glides, slows down all the way and lands on a mark", async ({ page, browserName }) => {
  const box = await open(page);
  const y = box.y + 50;
  await page.mouse.move(box.x + 120, y);
  await page.mouse.down();
  for (let step = 1; step <= 8; step++) {
    await page.mouse.move(box.x + 120 + step * 16, y);
    await page.waitForTimeout(10);
  }
  await record(page, "");
  await page.mouse.up();
  await page.waitForTimeout(1500);
  const samples = await stopRecording(page);
  const times = steps(samples.map(({ time }) => time));
  // Pixels in a sixtieth of a second, so an uneven display frame does not look like a push.
  const speeds = steps(samples.map(({ playhead }) => playhead)).map((step, i) => (step * 16.7) / (times[i] || 16.7));
  const from = speeds.findIndex((speed) => Math.abs(speed) > 0.05);
  const moving = speeds.filter((speed) => Math.abs(speed) > 0.05).length;
  // Averaged over fifths of the glide, so one late display frame is not mistaken for a push.
  const glide = speeds.slice(from, from + moving);
  const part = Math.max(1, Math.floor(glide.length / 5));
  const pace = [0, 1, 2, 3, 4].map((n) => {
    const some = glide.slice(n * part, (n + 1) * part);
    return Math.round((some.reduce((sum, one) => sum + one, 0) / Math.max(1, some.length)) * 10) / 10;
  });
  const rest = samples.at(-1)?.frame ?? 0;
  const mark = await page.evaluate((frame) => {
    const film = window.lab?.film;
    const marks = film ? [...film.scenes, ...film.beats].map(({ at }) => at) : [];
    return Math.min(...marks.map((one) => Math.abs(one - frame)));
  }, rest);
  const travelled = worst([(samples.at(-1)?.playhead ?? 0) - (samples[0]?.playhead ?? 0)]);
  report(browserName, "flick", { travelledPx: travelled, displayFrames: moving, pace, restsFromMark: mark });
  expect(travelled).toBeGreaterThan(30);
  expect(steps(pace).every((change) => change <= 0.2)).toBe(true);
  expect(Number.isInteger(rest)).toBe(true);
});

test("a press stops a flick where it is", async ({ page }) => {
  const box = await open(page);
  const y = box.y + 50;
  await page.mouse.move(box.x + 120, y);
  await page.mouse.down();
  for (let step = 1; step <= 8; step++) {
    await page.mouse.move(box.x + 120 + step * 30, y);
    await page.waitForTimeout(8);
  }
  await page.mouse.up();
  await page.waitForTimeout(60);
  await page.mouse.move(box.x + 500, y);
  await page.mouse.down();
  await page.waitForTimeout(300);
  const held = await page.evaluate(() => window.lab?.player.frame);
  await page.waitForTimeout(300);
  expect(await page.evaluate(() => window.lab?.player.frame)).toBe(held);
  await page.mouse.up();
});

test("a click on a voice that does not fit makes room for it", async ({ page }) => {
  const box = await open(page);
  const place = await page.evaluate(() => {
    const root = document.querySelector(".alm-strip");
    const strip = root && window.bench.stripOf(root);
    const beat = window.lab?.film.beats.find((one) => one.id === "beat-3-0");
    return { x: strip && beat ? strip.toX(beat.at + beat.frames) : 0, over: beat?.overrun ?? 0 };
  });
  expect(place.over).toBeGreaterThan(0);
  await page.mouse.click(box.x + place.x + 4, box.y + 96);
  await page.waitForTimeout(100);
  const after = await page.evaluate(() => window.lab?.film.beats.find((one) => one.id === "beat-3-0"));
  expect(after?.overrun).toBeUndefined();
  expect(after?.frames).toBe(20 + place.over + 8);
});

test.describe("under a thumb", () => {
  test.use({ hasTouch: true, viewport: { width: 390, height: 760 } });

  /** Fingers, as the browser would report them. Playwright has one finger and no pinch. */
  async function fingers(page: Page, path: Array<Array<[number, number]>>, pause = 12): Promise<void> {
    await page.evaluate(
      async ({ moves, wait }) => {
        const root = document.querySelector(".alm-strip");
        if (!root) throw new Error("no strip");
        const { left, top } = root.getBoundingClientRect();
        const send = (type: string, id: number, [x, y]: [number, number]): void => {
          root.dispatchEvent(
            new PointerEvent(type, {
              pointerId: id + 10,
              pointerType: "touch",
              isPrimary: id === 0,
              button: type === "pointermove" ? -1 : 0,
              clientX: left + x,
              clientY: top + y,
              bubbles: true,
            }),
          );
        };
        const first = moves[0] ?? [];
        first.forEach((at, id) => send("pointerdown", id, at));
        for (const move of moves.slice(1)) {
          await new Promise((done) => setTimeout(done, wait));
          move.forEach((at, id) => send("pointermove", id, at));
        }
        (moves.at(-1) ?? []).forEach((at, id) => send("pointerup", id, at));
      },
      { moves: path, wait: pause },
    );
  }
  const state = (page: Page): Promise<{ frame: number; scale: number }> =>
    page.evaluate(() => {
      const root = document.querySelector(".alm-strip");
      const strip = root && window.bench.stripOf(root);
      return { frame: strip?.playheadAt.frame ?? -1, scale: strip?.view.scale ?? 0 };
    });

  test("the film moves with the thumb, coasts, and springs back from the end", async ({ page, browserName }) => {
    await open(page, "hundred");
    const start = await state(page);
    await fingers(page, Array.from({ length: 21 }, (_, i) => [[300 - i * 5, 50]]), 24);
    await page.waitForTimeout(60);
    const slow = await state(page);
    const dragged = (slow.frame - start.frame) * start.scale;
    await fingers(page, Array.from({ length: 9 }, (_, i) => [[300 - i * 24, 50]]), 10);
    const released = await state(page);
    await page.waitForTimeout(2200);
    const rest = await state(page);
    await fingers(page, Array.from({ length: 30 }, (_, i) => [[20 + i * 12, 50]]), 6);
    await page.waitForTimeout(2600);
    // Pull well past the start, and hold.
    await page.evaluate(() => window.lab?.player.seek(0));
    await page.waitForTimeout(400);
    await fingers(page, Array.from({ length: 20 }, (_, i) => [[60 + i * 14, 50]]), 16);
    const pulled = await state(page);
    await page.waitForTimeout(700);
    const back = await state(page);
    report(browserName, "thumb", {
      draggedPx: Math.round(dragged),
      coastedPx: Math.round((rest.frame - released.frame) * start.scale),
      pastStartPx: Math.round(-pulled.frame * start.scale),
      restsAt: back.frame,
    });
    expect(Math.abs(dragged - 100)).toBeLessThan(6);
    expect(rest.frame).toBeGreaterThan(released.frame);
    expect(back.frame).toBe(0);
  });

  test("a pinch zooms around the playhead, and lifting off does not jump", async ({ page, browserName }) => {
    await open(page, "hundred");
    await page.evaluate(() => window.lab?.player.seek(3000));
    await page.waitForTimeout(400);
    const before = await state(page);
    await fingers(page, Array.from({ length: 25 }, (_, i) => [[190 - i * 4, 50], [210 + i * 4, 50]]));
    await page.waitForTimeout(400);
    const after = await state(page);
    report(browserName, "pinch", { times: Math.round((after.scale / before.scale) * 10) / 10, movedFrames: after.frame - before.frame });
    expect(after.scale / before.scale).toBeGreaterThan(4);
    expect(Math.abs(after.frame - before.frame)).toBeLessThanOrEqual(1);
  });
});
