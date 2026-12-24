import { expect, test } from "./browser";
import { openBench, openPlayer, percentile, report, showFixture } from "./probe";

const TEN = [10, 200, 35, 36, 65, 66, 150, 3, 281, 100];

test("ten jumps land on the exact frame, read from a real screenshot", async ({ page, browserName }) => {
  await openPlayer(page, "cuts");
  const times: number[] = [];
  for (const frame of TEN) {
    const { want, ms } = await page.evaluate(async (target) => {
      const { player } = window;
      const { film } = player.getState();
      if (!film) throw new Error("no film");
      const started = performance.now();
      const seen = new Promise<void>((done) => {
        const stop = player.onPicture((shown) => {
          if (shown !== target) return;
          stop();
          done();
        });
      });
      player.seek(target);
      await seen;
      const took = performance.now() - started;
      const { clip, frame: inside } = window.wanted(film, target);
      return { want: `${clip}:${inside}`, ms: took };
    }, frame);
    const shot = await page.screenshot({ path: test.info().outputPath(`frame-${frame}.png`) });
    const url = `data:image/png;base64,${shot.toString("base64")}`;
    expect(await page.evaluate((source) => window.readPicture(source), url), `frame ${frame}`).toBe(want);
    times.push(ms);
  }
  report(browserName, "seek to picture, ms", { median: percentile(times, 0.5), worst: percentile(times, 1) });
  expect(Math.max(...times)).toBeLessThan(300);
});

test("cold jumps across a hundred scenes show a picture in time", async ({ page, browserName }) => {
  await openPlayer(page, "hundred");
  const times = await page.evaluate(async () => {
    const { player } = window;
    const { film } = player.getState();
    if (!film) return [];
    const targets = film.segments.filter((one) => one.picture.type === "video").filter((_, i) => i % 5 === 0);
    const took: number[] = [];
    for (const { at } of [...targets].reverse().slice(0, 14)) {
      const started = performance.now();
      const seen = new Promise<void>((done) => {
        const stop = player.onPicture((shown) => {
          if (shown !== at + 7) return;
          stop();
          done();
        });
      });
      player.seek(at + 7);
      await seen;
      took.push(performance.now() - started);
    }
    return took;
  });
  report(browserName, "cold seek to picture, ms", {
    jumps: times.length,
    median: percentile(times, 0.5),
    worst: percentile(times, 1),
  });
  expect(Math.max(...times)).toBeLessThan(300);
});

test("a wild scrub always ends on the right picture", async ({ page, browserName }) => {
  await openPlayer(page, "cuts");
  const runs = await page.evaluate(async () => {
    const { player, host } = window;
    const { film } = player.getState();
    if (!film) throw new Error("no film");
    const results: Array<{ want: string; got: string; ms: number }> = [];
    for (let round = 0; round < 20; round++) {
      // Across every clip, faster than any of them can open.
      for (let jump = 0; jump < 14; jump++) {
        player.seek((jump * 97 + round * 31) % film.frames);
        await new Promise((done) => setTimeout(done, 3));
      }
      const last = (round * 53 + 11) % film.frames;
      const { clip, frame } = window.wanted(film, last);
      const want = `${clip}:${frame}`;
      const started = performance.now();
      player.seek(last);
      let got = "";
      // It has to be the right one in the end. How long that takes is reported, not judged:
      // with the machine at six times its load, WebKit has needed 1.5 s for one seek.
      while (got !== want && performance.now() - started < 5000) {
        await new Promise(requestAnimationFrame);
        got = window.readFront(host);
      }
      results.push({ want, got, ms: Math.round(performance.now() - started) });
    }
    return results;
  });
  report(browserName, "after a wild scrub, ms", {
    median: percentile(runs.map(({ ms }) => ms), 0.5),
    worst: percentile(runs.map(({ ms }) => ms), 1),
  });
  for (const { want, got } of runs) expect(got).toBe(want);
});

test("the right picture comes even when the browser drops seeks", async ({ page, browserName }) => {
  await openBench(page);
  // Every eighth seek does nothing and says nothing, which WebKit really does now and then.
  await page.evaluate(() => {
    const real = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "currentTime");
    let count = 0;
    Object.defineProperty(HTMLMediaElement.prototype, "currentTime", {
      ...(real?.get && { get: real.get }),
      set(this: HTMLMediaElement, at: number) {
        count += 1;
        if (count % 8 !== 0) real?.set?.call(this, at);
      },
    });
  });
  await showFixture(page, "cuts");
  const waits = await page.evaluate(async () => {
    const { player, host } = window;
    const { film } = player.getState();
    if (!film) throw new Error("no film");
    const took: number[] = [];
    for (let round = 0; round < 40; round++) {
      const frame = (round * 53 + 11) % film.frames;
      const { clip, frame: inside } = window.wanted(film, frame);
      const started = performance.now();
      player.seek(frame);
      while (window.readFront(host) !== `${clip}:${inside}`) {
        if (performance.now() - started > 8000) return [...took, Number.POSITIVE_INFINITY];
        await new Promise(requestAnimationFrame);
      }
      took.push(performance.now() - started);
    }
    return took;
  });
  report(browserName, "with one seek in eight dropped, ms", { median: percentile(waits, 0.5), worst: percentile(waits, 1) });
  expect(waits).toHaveLength(40);
  expect(Math.max(...waits)).toBeLessThan(8000);
});

test("cuts play with no black, no stall and no wrong frame", async ({ page, browserName }) => {
  await openPlayer(page, "cuts");
  const run = await page.evaluate(async () => {
    const { player, host } = window;
    const { film } = player.getState();
    if (!film) throw new Error("no film");
    player.play();
    const ticks: Array<{ position: number; code: string; time: number }> = [];
    await new Promise<void>((done) => {
      const tick = (time: number): void => {
        const { status } = player.getState();
        if (status !== "playing") {
          done();
          return;
        }
        ticks.push({ position: player.position, code: window.readFront(host), time });
        requestAnimationFrame(tick);
      };
      tick(performance.now());
    });
    const errors: Record<string, number> = {};
    const cuts: Record<string, number> = {};
    let unreadable = 0;
    let wrongClip = 0;
    const seen = new Set<string>();
    for (const { position, code } of ticks) {
      const want = window.wanted(film, Math.floor(position));
      const [clip, frame] = code.split(":").map(Number);
      if (frame === undefined || clip === undefined) {
        unreadable++;
        continue;
      }
      seen.add(code);
      if (clip !== want.clip) {
        wrongClip++;
        continue;
      }
      const error = String(frame - want.frame);
      errors[error] = (errors[error] ?? 0) + 1;
      if (want.into < 3) cuts[error] = (cuts[error] ?? 0) + 1;
    }
    const all = film.segments.flatMap((segment) =>
      Array.from({ length: segment.frames }, (_, i) => {
        const { clip, frame } = window.wanted(film, segment.at + i);
        return `${clip}:${frame}`;
      }),
    );
    const missed = all.filter((code) => !seen.has(code)).length;
    return { ticks: ticks.length, errors, cuts, unreadable, wrongClip, frames: all.length, missed };
  });
  report(browserName, "cuts", run);
  expect(run.ticks).toBeGreaterThan(400);
  expect(run.unreadable).toBe(0);
  expect(run.wrongClip).toBeLessThanOrEqual(2);
  const late = Object.entries(run.errors).filter(([error]) => Math.abs(Number(error)) > 1);
  expect(late.reduce((sum, [, count]) => sum + count, 0)).toBeLessThan(run.ticks * 0.02);
  expect(run.missed).toBeLessThan(run.frames * 0.04);
});

test("a video's own sound is switched off, so an iPhone can keep it in step", async ({ page, browserName }) => {
  test.skip(browserName !== "webkit", "Only Safari has audio tracks to switch off.");
  await openPlayer(page, "cuts");
  const enabled = await page.evaluate(async () => {
    window.player.play();
    await new Promise((done) => setTimeout(done, 3000));
    type Tracks = Iterable<{ enabled: boolean }>;
    return [...window.host.querySelectorAll("video")].map((video) =>
      [...(video as HTMLVideoElement & { audioTracks: Tracks }).audioTracks].map((track) => track.enabled),
    );
  });
  expect(enabled.length).toBeGreaterThan(1);
  expect(enabled.flat().length).toBeGreaterThan(1);
  expect(enabled.flat()).not.toContain(true);
});

test("what reaches the glass is never black, even at a cut", async ({ page, browserName }) => {
  await openPlayer(page, "cuts");
  const codes: string[] = [];
  // Screenshots are of the finished screen, so this sees what a canvas cannot. They are slow,
  // so play the film a few times to land close to the cuts.
  for (let round = 0; round < 3; round++) {
    await page.evaluate(() => {
      window.player.seek(0);
      window.player.play();
    });
    while (await page.evaluate(() => window.player.getState().status === "playing")) {
      const shot = await page.screenshot({ type: "png" });
      const url = `data:image/png;base64,${shot.toString("base64")}`;
      codes.push(await page.evaluate((source) => window.readPicture(source), url));
    }
  }
  const black = codes.filter((code) => !/^\d+:\d+$/.test(code)).length;
  report(browserName, "composited screenshots while playing", { taken: codes.length, black });
  expect(codes.length).toBeGreaterThan(60);
  expect(black).toBe(0);
});

test("four takes stay within one frame of each other", async ({ page, browserName }) => {
  await openBench(page);
  await page.evaluate(async () => {
    const { FilmPlayer, buildFilm, labUrl, loadManifest, projects } = window.bench;
    const manifest = await loadManifest();
    window.player = new FilmPlayer({ resolve: labUrl });
    window.host = document.createElement("div");
    document.body.append(window.host);
    [0, 1, 2, 3].forEach((take) => {
      const film = buildFilm(
        projects.buildProject(manifest, [{ title: "", beats: [{ take: `take-${take}`, frames: 230 }] }]),
      );
      const box = document.createElement("div");
      box.className = "box";
      box.style.cssText = "position:relative;width:480px;height:270px;float:left";
      window.host.append(box);
      if (take === 0) window.player.setFilm(film);
      window.player.attach(box, film, { slots: 2, ahead: 1 });
    });
  });
  await page.mouse.click(4, 4);
  await page.waitForTimeout(1200);
  const spreads = await page.evaluate(async () => {
    const boxes = [...document.querySelectorAll(".box")];
    window.player.play();
    const found: number[] = [];
    await new Promise<void>((done) => {
      const tick = (): void => {
        if (window.player.getState().status !== "playing") return done();
        const frames = boxes.map((box) => Number(window.readFront(box).split(":")[1]));
        found.push(Math.max(...frames) - Math.min(...frames));
        requestAnimationFrame(tick);
      };
      tick();
    });
    return found;
  });
  const count = (size: number): number => spreads.filter((spread) => spread === size).length;
  report(browserName, "four takes, spread in frames", {
    ticks: spreads.length,
    same: count(0),
    one: count(1),
    more: spreads.length - count(0) - count(1),
  });
  expect(spreads.length).toBeGreaterThan(300);
  // One display frame can catch a file mid-change. Anything lasting would be seen.
  expect(spreads.filter((spread) => spread > 1).length).toBeLessThanOrEqual(spreads.length * 0.01);
  expect(Math.max(...spreads)).toBeLessThanOrEqual(2);
});

test("a film edited while it plays keeps its place", async ({ page, browserName }) => {
  await openPlayer(page, "demo");
  const run = await page.evaluate(async () => {
    const { bench, player } = window;
    const manifest = await bench.loadManifest();
    const entities = bench.projects.demoProject(manifest);
    const { withGap } = bench;
    const film = player.getState().film;
    const beat = film?.beats[3];
    if (!film || !beat) throw new Error("no beat");
    player.seek(beat.at + 4);
    player.play();
    await new Promise((done) => setTimeout(done, 500));
    const before = { offset: player.position - beat.at, late: player.stats.late };
    const next = bench.buildFilm(withGap(entities, "beat-0-0", 60), { mix: bench.projects.scores() });
    player.setFilm(next);
    const moved = next.beats[3];
    const after = { offset: player.position - (moved?.at ?? 0), late: player.stats.late };
    await new Promise((done) => setTimeout(done, 300));
    return {
      shifted: (moved?.at ?? 0) - beat.at,
      jump: after.offset - before.offset,
      status: player.getState().status,
      late: player.stats.late - before.late,
      went: player.position - (moved?.at ?? 0) - after.offset,
    };
  });
  report(browserName, "edit while playing, frames", run);
  expect(run.shifted).toBe(48);
  expect(Math.abs(run.jump)).toBeLessThan(0.5);
  expect(run.status).toBe("playing");
  expect(run.late).toBe(0);
  expect(run.went).toBeGreaterThan(5);
});

test("nothing is left behind when a player goes away", async ({ page }) => {
  await openPlayer(page, "cuts");
  const left = await page.evaluate(async () => {
    const { bench } = window;
    const film = window.player.getState().film;
    if (!film) throw new Error("no film");
    window.player.dispose();
    for (let round = 0; round < 12; round++) {
      const player = new bench.FilmPlayer({ resolve: bench.labUrl });
      player.setFilm(film);
      player.attach(window.host);
      player.play();
      await new Promise((done) => setTimeout(done, 60));
      player.dispose();
    }
    return { videos: document.querySelectorAll("video").length, children: window.host.childElementCount };
  });
  expect(left).toEqual({ videos: 0, children: 0 });
});
