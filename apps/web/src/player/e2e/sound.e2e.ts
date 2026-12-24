import { expect, test } from "./browser";
import { openPlayer, report } from "./probe";

test("switching scores has no gap and no click", async ({ page, browserName }) => {
  await openPlayer(page, "demo");
  const run = await page.evaluate(async () => {
    const { Mixer, VoicePool } = window.bench;
    const rate = 48_000;
    const context = new OfflineAudioContext(1, rate * 2, rate);
    const load = async (name: string): Promise<AudioBuffer> => {
      const bytes = await (await fetch(`/.run/player-lab/${name}.wav`)).arrayBuffer();
      return context.decodeAudioData(bytes);
    };
    const buffers = new Map([
      ["low", await load("tone-330")],
      ["high", await load("tone-550")],
    ]);
    const film = window.player.getState().film;
    if (!film) throw new Error("no film");
    const scores = ["low", "high"].map((id) => ({ id, name: id, assetId: id, rights: "cleared" as const }));
    const plain = { ...film, tracks: [], scores };
    const mixer = new Mixer(context);
    mixer.apply(plain, new Map(), "low", 0);
    const flat = { when: 0, until: 2, offset: 0, rate: 1, gain: 1, fadeIn: 0, fadeOut: 0, elapsed: 0 };
    new VoicePool(mixer).reconcile(
      ["low", "high"].map((id) => ({ key: id, url: id, channel: `score:${id}`, ...flat })),
      0,
      (url) => buffers.get(url),
    );
    mixer.apply(plain, new Map(), "high", 1);
    const sound = (await context.startRendering()).getChannelData(0);

    /** How much of a tone is in a short window. */
    const tone = (hertz: number, from: number, length: number): number => {
      let re = 0;
      let im = 0;
      for (let i = 0; i < length; i++) {
        const angle = (2 * Math.PI * hertz * (from + i)) / rate;
        re += (sound[from + i] ?? 0) * Math.cos(angle);
        im += (sound[from + i] ?? 0) * Math.sin(angle);
      }
      return (2 * Math.hypot(re, im)) / length;
    };
    const step = 48;
    const window_ = rate / 110; // A whole number of cycles of both tones.
    const steady = { low: tone(330, rate / 2, window_ * 10), high: tone(550, rate * 1.5, window_ * 10) };
    let begin = 0;
    let end = 0;
    let quietest = Number.POSITIVE_INFINITY;
    for (let at = rate * 0.9; at < rate * 1.2; at += step) {
      const low = tone(330, at, window_) / steady.low;
      const high = tone(550, at, window_) / steady.high;
      quietest = Math.min(quietest, low + high);
      if (!begin && high > 0.05) begin = at;
      if (!end && high > 0.98) end = at;
    }
    const jump = (from: number, to: number): number => {
      let worst = 0;
      for (let i = from + 1; i < to; i++) {
        worst = Math.max(worst, Math.abs((sound[i] ?? 0) - (sound[i - 1] ?? 0)));
      }
      return worst;
    };
    return {
      switchMs: ((end - begin) / rate) * 1000,
      quietestShare: quietest,
      stepDuring: jump(rate * 0.99, rate * 1.06),
      stepSteady: Math.max(jump(rate / 2, rate * 0.9), jump(rate * 1.2, rate * 1.6)),
    };
  });
  report(browserName, "score switch, offline render", run);
  expect(run.switchMs).toBeLessThan(100);
  expect(run.quietestShare).toBeGreaterThan(0.9);
  expect(run.stepDuring).toBeLessThan(run.stepSteady * 1.05);
});

test("the live mix keeps going through a score switch and an edit", async ({ page, browserName }) => {
  await openPlayer(page, "demo");
  const run = await page.evaluate(async () => {
    const { bench, player } = window;
    player.seek(90);
    player.play();
    await new Promise((done) => setTimeout(done, 700));
    const output = player.output;
    if (!output) throw new Error("no sound");
    const { context } = output;
    // An old node, but it hands every sample to the page in both engines.
    const tap = context.createScriptProcessor(1024, 1, 1);
    const blocks: Float32Array[] = [];
    tap.onaudioprocess = (event) => blocks.push(event.inputBuffer.getChannelData(0).slice());
    output.connect(tap);
    tap.connect(context.destination);
    await new Promise((done) => setTimeout(done, 500));
    const asked = performance.now();
    player.setScore("score-high");
    const returned = performance.now() - asked;
    await new Promise((done) => setTimeout(done, 500));
    const voices = player.stats.voices;
    const entities = bench.projects.demoProject(await bench.loadManifest());
    player.setFilm(bench.buildFilm(bench.withGap(entities, "beat-5-1", 30), { mix: bench.projects.scores() }));
    await new Promise((done) => setTimeout(done, 500));
    tap.disconnect();
    output.disconnect(tap);
    const sound = blocks.flatMap((block) => [...block]);
    let silence = 0;
    let longest = 0;
    for (const sample of sound) {
      silence = Math.abs(sample) < 0.0005 ? silence + 1 : 0;
      longest = Math.max(longest, silence);
    }
    return {
      seconds: sound.length / context.sampleRate,
      longestSilenceMs: (longest / context.sampleRate) * 1000,
      callMs: returned,
      voices,
      score: player.getState().scoreId,
    };
  });
  report(browserName, "live mix capture", run);
  expect(run.seconds).toBeGreaterThan(1);
  expect(run.longestSilenceMs).toBeLessThan(5);
  expect(run.score).toBe("score-high");
});

test("an imported film sounds the same across a scene boundary as it does in the file", async ({ page, browserName }) => {
  await openPlayer(page, "demo");
  const run = await page.evaluate(async () => {
    const { Mixer, VoicePool, buildFilm, loadManifest, placedSounds, planPass, planVoices, projects } = window.bench;
    const film = buildFilm(projects.importedScenes(await loadManifest()));
    const rate = 48_000;
    const boundary = film.scenes[1]?.at ?? 0;
    const frames = boundary + 24;
    const context = new OfflineAudioContext(1, (frames / film.fps) * rate, rate);
    const buffers = new Map<string, AudioBuffer>();
    for (const { assetId } of film.sounds) {
      if (buffers.has(assetId)) continue;
      const file = await fetch(`/.run/player-lab/${film.media[assetId]?.sha256}`);
      buffers.set(assetId, await context.decodeAudioData(await file.arrayBuffer()));
    }
    const mixer = new Mixer(context);
    mixer.apply(film, new Map(), null, 0);
    const whole = { range: { at: 0, frames: film.frames }, looping: false, waitForCues: false };
    const voices = planVoices(placedSounds(film), [planPass(film, 0, 0, 1, whole)], 0, 1e6, (id) => id);
    new VoicePool(mixer).reconcile(voices, 0, (id) => buffers.get(id));
    const heard = (await context.startRendering()).getChannelData(0);
    // What it should be: the same files, added up with no player in between.
    const cut = Math.round((boundary / film.fps) * rate);
    const near = rate / 20;
    let worst = 0;
    let loudest = 0;
    for (let i = cut - near; i < cut + near; i++) {
      let wanted = 0;
      for (const sound of film.sounds) {
        const start = (sound.at / film.fps) * rate;
        if (i < start || i >= start + (sound.frames / film.fps) * rate) continue;
        const from = Math.round(i - start + (sound.in / film.fps) * rate);
        wanted += (buffers.get(sound.assetId)?.getChannelData(0)[from] ?? 0) * 10 ** (sound.gainDb / 20);
      }
      worst = Math.max(worst, Math.abs((heard[i] ?? 0) - wanted));
      loudest = Math.max(loudest, Math.abs(wanted));
    }
    return { files: buffers.size, sounds: film.sounds.length, voices: voices.length, loudest, worst };
  });
  report(browserName, "samples either side of a scene boundary", run);
  expect(run.sounds).toBeGreaterThan(run.voices);
  expect(run.loudest).toBeGreaterThan(0.05);
  expect(run.worst).toBeLessThan(0.0005);
});

test("sound and picture agree", async ({ page, browserName }) => {
  await openPlayer(page, "imported");
  const run = await page.evaluate(async () => {
    const { player, host } = window;
    player.seek(30);
    player.play();
    await new Promise((done) => setTimeout(done, 600));
    const output = player.output;
    if (!output) throw new Error("no sound");
    // The clip beeps on every whole second, so on every 24th frame.
    const { context } = output;
    const meter = context.createAnalyser();
    meter.fftSize = 512;
    output.connect(meter);
    const samples = new Float32Array(meter.fftSize);
    const heard: number[] = [];
    let loud = true;
    await new Promise<void>((done) => {
      const tick = (): void => {
        meter.getFloatTimeDomainData(samples);
        const now = samples.some((sample) => Math.abs(sample) > 0.05);
        if (now && !loud) heard.push(Number(window.readFront(host).split(":")[1]) % 24);
        loud = now;
        if (heard.length >= 5) done();
        else requestAnimationFrame(tick);
      };
      tick();
    });
    return heard.map((frame) => (frame > 12 ? frame - 24 : frame));
  });
  report(browserName, "frame on screen when each beep starts, 0 is perfect", run);
  expect(run.every((frame) => Math.abs(frame) <= 2)).toBe(true);
});

test("every second of a long video is heard", async ({ page, browserName }) => {
  await openPlayer(page, "beeps");
  const run = await page.evaluate(async () => {
    const { BufferStore, labUrl } = window.bench;
    const media = window.player.getState().film?.media.beeps;
    if (!media) throw new Error("no film");
    const url = labUrl(media, "beeps", "sound");
    const isPlayed = performance.getEntriesByType("resource").some(({ name }) => name.endsWith(url));
    // The waveform of what was really decoded, not the one the worker measured.
    const sounds = new BufferStore();
    await sounds.load(url);
    const peaks = sounds.peaks(url);
    if (!peaks) throw new Error("nothing decoded");
    // A beep starts where a loud stretch follows a quiet one.
    const isLoud = Array.from(peaks.values, (value) => value > 25);
    const beeps = isLoud.flatMap((loud, index) => (loud && !isLoud[index - 1] ? [index / peaks.perSecond] : []));
    return { isPlayed, seconds: peaks.values.length / peaks.perSecond, beeps };
  });
  report(browserName, "a video of 2:20", { seconds: run.seconds, beeps: run.beeps.length, last: run.beeps.at(-1) });
  expect(run.isPlayed).toBe(true);
  expect(run.beeps.map(Math.round)).toEqual(Array.from({ length: 140 }, (_, second) => second));
  expect(Math.max(...run.beeps.map((at, second) => Math.abs(at - second)))).toBeLessThan(0.03);
});
