import { type Browser, expect, type Page, silence, test } from "../src/test/browser";

/** 80 decibels under full. Nobody hears it, also where nothing silences it, and a meter reads it well. */
const FAINT = 0.0001;

declare global {
  interface Window {
    /** What is on its way to the speakers, read right in front of them. */
    leaving: AnalyserNode[];
    /** How loud an element really is, whatever it says. */
    levelOf: (element: HTMLMediaElement) => number;
  }
}

/** Has to be in the page before the silence, or it would read what goes into it. */
function meter(): void {
  type Wire = (this: AudioNode, to: AudioNode, ...ports: number[]) => AudioNode;
  const connect = AudioNode.prototype.connect as unknown as Wire;
  const volume = Object.getOwnPropertyDescriptor(HTMLMediaElement.prototype, "volume");
  window.leaving = [];
  window.levelOf = (element) => volume?.get?.call(element) as number;
  const wire: Wire = function (to, ...ports) {
    if (to instanceof AudioDestinationNode && !(to.context instanceof OfflineAudioContext)) {
      const analyser = new AnalyserNode(to.context);
      connect.call(this, analyser);
      window.leaving.push(analyser);
    }
    return connect.call(this, to, ...ports);
  };
  Object.assign(AudioNode.prototype, { connect: wire });
}

/** A tone and a sound file, played as ALM plays them. */
async function play(page: Page) {
  // A press, because a browser may keep a page quiet until there is one.
  await page.setContent("<button>Play</button>");
  await page.getByRole("button").click();
  return page.evaluate(async (faint) => {
    const context = new AudioContext();
    await context.resume();
    const tone = new OscillatorNode(context, { frequency: 440 });
    const mix = new GainNode(context, { gain: faint });
    const desk = new AnalyserNode(context);
    tone.connect(mix).connect(desk);
    const returned = mix.connect(context.destination);
    tone.start();

    const rate = 8000;
    const file = new DataView(new ArrayBuffer(44 + rate * 4));
    const word = (at: number, letters: string) => [...letters].forEach((letter, index) => file.setUint8(at + index, letter.charCodeAt(0)));
    word(0, "RIFF"); word(8, "WAVEfmt "); word(36, "data");
    file.setUint32(4, 36 + rate * 4, true); file.setUint32(16, 16, true); file.setUint32(24, rate, true);
    file.setUint32(28, rate * 2, true); file.setUint32(40, rate * 4, true);
    file.setUint16(20, 1, true); file.setUint16(22, 1, true); file.setUint16(32, 2, true); file.setUint16(34, 16, true);
    for (let at = 0; at < rate * 2; at += 1) file.setInt16(44 + at * 2, at % 20 < 10 ? 3 : -3, true);
    const element = new Audio(URL.createObjectURL(new Blob([file], { type: "audio/wav" })));
    await element.play();
    await new Promise((done) => setTimeout(done, 700));

    const peak = (analyser: AnalyserNode): number => {
      const samples = new Float32Array(analyser.fftSize);
      analyser.getFloatTimeDomainData(samples);
      return Math.max(...samples.map(Math.abs));
    };
    const read = {
      desk: peak(desk), speakers: Math.max(...window.leaving.map(peak)), clock: context.currentTime, isDestination: returned === (context.destination as AudioNode),
      file: { level: window.levelOf(element), says: element.volume, muted: element.muted, at: element.currentTime },
    };
    element.pause();
    mix.disconnect(context.destination);
    await new Promise((done) => setTimeout(done, 100));
    return { ...read, deskAfter: peak(desk) };
  }, FAINT);
}

test("nothing a test plays reaches the speakers, and everything can still be measured", async ({ playwright, browserName }) => {
  const own: Browser = await playwright[browserName].launch();
  const open = async (isSilent: boolean) => {
    const context = await own.newContext();
    await context.addInitScript(meter);
    if (isSilent) await silence(context);
    return play(await context.newPage());
  };
  const [loud, quiet] = [await open(false), await open(true)];
  await own.close();
  console.log(`${browserName} at the speakers: ${loud.speakers.toExponential(2)} before, ${quiet.speakers} after. At the desk: ${loud.desk.toExponential(2)}, ${quiet.desk.toExponential(2)}. A file: ${loud.file.level}, ${quiet.file.level}.`);
  expect(loud.speakers).toBeGreaterThan(FAINT * 0.9);
  expect(quiet.speakers).toBe(0);
  expect(loud.file.level).toBe(1);
  expect(quiet.file.level).toBe(0);
  // What the app and its tests see is the same.
  for (const run of [loud, quiet]) {
    expect(run.desk).toBeGreaterThan(FAINT * 0.9);
    expect(run.clock).toBeGreaterThan(0.5);
    expect(run).toMatchObject({ isDestination: true, file: { says: 1, muted: false } });
    expect(run.file.at).toBeGreaterThan(0.3);
    expect(run.deskAfter).toBeGreaterThan(FAINT * 0.9);
  }
});

test("every page of a test is silent, however it was opened", async ({ page, context, browser }) => {
  const isSilent = (one: Page) => one.evaluate(() => !/native code/.test(AudioNode.prototype.connect.toString()));
  const other = await browser.newContext();
  expect(await Promise.all([page, await context.newPage(), await other.newPage(), await browser.newPage()].map(isSilent))).toEqual([true, true, true, true]);
  await other.close();
});
