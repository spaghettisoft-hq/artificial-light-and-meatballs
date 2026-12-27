import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { once } from "node:events";
import { readFile, writeFile } from "node:fs/promises";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { measureLoudness } from "../cut/loudness.ts";
import { runProgram } from "../tools/program.ts";
import { TooLong, ttsAdapter, voiceFor } from "../voice/adapter.ts";
import { kokoroTokens, kokoroVoice } from "../voice/kokoro.ts";
import { kokoroPhonemes, prepare } from "../voice/kokoro-words.ts";
import { Listener } from "../voice/listener.ts";
import { chosenEar, chosenVoice } from "../voice/model.ts";
import { macVoices, windowsVoice } from "../voice/os-voice.ts";
import { Phonemizer } from "../voice/phonemes.ts";
import { piperIds } from "../voice/piper.ts";
import { fromWav, levelLine, LINE_LUFS, loudnessOf, type Sound, toWav, trimSilence } from "../voice/sound.ts";
import { Speaker } from "../voice/speaker.ts";
import { SCRATCH_VOICES } from "../voice/voices.ts";
import { halve, onlyWords, sentences, spokenWords } from "../voice/words.ts";
import { scratch } from "./helpers.ts";

/** Whether the real models are on this machine. */
const ready = { voice: (await chosenVoice()).state === "ready", ear: (await chosenEar()).state === "ready" };

/** A made-up voice: so many seconds at each level. */
function spokenAs(rate: number, parts: readonly (readonly [seconds: number, level: number])[]): Sound {
  const samples = parts.flatMap(([seconds, level]) => Array.from({ length: Math.round(seconds * rate) }, (_, n) => level * Math.sin((2 * Math.PI * 200 * n) / rate) * (0.6 + 0.4 * Math.sin((2 * Math.PI * 4 * n) / rate))));
  return { samples: Float32Array.from(samples), rate };
}
const decibels = (samples: Float32Array): number => 10 * Math.log10(samples.reduce((sum, one) => sum + one ** 2, 0) / samples.length);
/** What FFmpeg measures. A player gives one channel to both ears, and `measureLoudness` takes both, so that is 3 dB more than the file has. */
async function heardByFfmpeg({ samples, rate }: Sound) {
  const both = Float32Array.from({ length: Math.floor((samples.length * 48_000) / rate) * 2 }, (_, n) => {
    const at = (Math.floor(n / 2) * rate) / 48_000;
    const [one = 0, other = one] = samples.subarray(Math.floor(at), Math.floor(at) + 2);
    return one + (other - one) * (at % 1);
  });
  const { lufs, peakDb } = await measureLoudness(both);
  return { lufs: lufs - 10 * Math.log10(2), peakDb };
}

describe("scratch voices", () => {
  it("skip stage directions and keep every word of a long line", () => {
    assert.equal(spokenWords("(whispering) Hang on. *What*  is [beat] that?"), "Hang on. What is that?");
    assert.equal(spokenWords("(She leaves.)"), "");
    const line = `${"This one goes on and on without a stop ".repeat(12)}. Then it ends!`;
    const parts = sentences(line);
    assert(parts.length > 1 && parts.every((part) => part.length <= 280));
    assert.equal(parts.join(" ").replace(/\s+/g, " "), line.replace(/\s+/g, " "));
  });

  it("halve a part between words, or anywhere when it is all one word", () => {
    assert.deepEqual(halve("one two three four"), ["one two", "three four"]);
    assert.deepEqual(halve("123456"), ["123", "456"]);
  });

  it("lose the silence at both ends", () => {
    const samples = new Float32Array(24_000);
    for (let n = 6000; n < 18_000; n++) samples[n] = 0.05 * Math.sin(n / 5);
    const { samples: kept } = trimSilence({ samples, rate: 24_000 });
    assert(kept.length > 12_000 && kept.length < 12_000 + 24_000 * 0.12, `${kept.length}`);
    assert.equal(trimSilence({ samples: new Float32Array(100), rate: 24_000 }).samples.length, 0);
    assert(Math.max(...kept) <= 0.05 + 1e-6, "How loud it is stays as it was said.");
  });

  it("are as loud as each other over a whole line, by the same measure as FFmpeg's", async () => {
    for (const [rate, level] of [[16_000, 0.01], [22_050, 0.2], [24_000, 0.9], [48_000, 0.05]] as const) {
      const said = spokenAs(rate, [[2, level]]);
      const line = levelLine(said);
      assert(Math.abs(loudnessOf(line) - LINE_LUFS) < 0.2, `${loudnessOf(line)} LUFS at ${rate}`);
      const { lufs, peakDb } = await heardByFfmpeg(line);
      assert(Math.abs(lufs - LINE_LUFS) < 0.3 && peakDb <= -1, `FFmpeg hears ${lufs} LUFS and a peak of ${peakDb} dB.`);
    }
    const nothing = { samples: new Float32Array(2_400), rate: 24_000 };
    assert.deepEqual(levelLine(nothing), nothing);
    assert.equal(levelLine({ samples: new Float32Array(0), rate: 24_000 }).samples.length, 0);
  });

  it("keep a whisper a whisper next to a shout in the same line", () => {
    const parts = [[1.5, 0.02], [1.5, 0.4], [1.5, 0.1]] as const;
    const said = spokenAs(24_000, parts);
    const line = levelLine(said);
    const part = ({ samples }: Sound, index: number) => decibels(samples.subarray(index * 36_000 + 2_400, (index + 1) * 36_000 - 2_400));
    for (const [one, other] of [[0, 1], [1, 2]] as const) {
      const [before, after] = [part(said, other) - part(said, one), part(line, other) - part(line, one)];
      assert(Math.abs(before) > 10 && Math.abs(before - after) < 1, `${before} dB became ${after} dB.`);
    }
  });

  it("go to the model whole, unless it says a few sentences at a time", async () => {
    const speaker = (sentencesOnly: boolean, limit?: string) => {
      const plan = { said: join(folder, `${sentencesOnly}-${limit}`), limit };
      const one = new Speaker(new URL("./fake-voice.ts", import.meta.url), async () => ({ state: "ready", plan, entry: { outputRights: "cleared", sentences: sentencesOnly } }));
      after(() => one.close());
      return { one, said: async () => (await readFile(plan.said, "utf8")).trim().split("\n").map((line) => JSON.parse(line)) };
    };
    const folder = await scratch();
    const text = `${"She waited. And waited! ".repeat(14)}Then she left?`;
    const line = { text, voice: "ryan", speed: 1, emotion: "sad", stylePrompt: "close to tears", seed: 7, tags: ["sigh"] };
    const [whole, parts, short] = [speaker(false), speaker(true), speaker(false, "200")];
    await whole.one.speak(line);
    assert.deepEqual(await whole.said(), [line]);
    await parts.one.speak(line);
    assert((await parts.said()).length > 1);
    // One that can't hold it gets halves, and each of them knows how to say it.
    await short.one.speak(line);
    const asked = await short.said();
    assert.equal(asked[0].text, text);
    assert(asked.length > 2 && asked.every(({ emotion, seed }) => emotion === "sad" && seed === 7));
    assert.deepEqual((await whole.one.speak({ ...line, text: "…!" })).samples.length, 0);
  });

  it("copy nobody's voice without a yes, at any step", async () => {
    const line = { text: "Hello.", voice: "", speed: 1, referenceAudio: "/a/recording.wav" };
    const speaker = new Speaker(new URL("./fake-voice.ts", import.meta.url));
    after(() => speaker.close());
    const adapter = await ttsAdapter({ adapter: "os-voice", folder: "", voices: {} });
    for (const said of [{}, { consentVerified: false }, { consentVerified: "true" }, { consentVerified: 1 }] as { consentVerified?: boolean }[]) {
      await assert.rejects(speaker.speak({ ...line, ...said }), { name: "NoConsent" });
      await assert.rejects(adapter.speak({ ...line, ...said }), { name: "NoConsent" });
    }
    assert((await speaker.speak({ ...line, consentVerified: true })).samples.length > 0);
  });

  it("lets go of a line at once when its job is cancelled, and speaks the next one", async () => {
    // Stands in for a model that hangs while it loads, then for one that works.
    const speaker = new Speaker(new URL("./fake-voice.ts", import.meta.url));
    after(() => speaker.close());
    for (const text of ["hang", "hang while speaking"]) {
      process.env.FAKE_VOICE = text === "hang" ? "hangs-loading" : "";
      const started = performance.now();
      const cancel = new AbortController();
      setTimeout(() => cancel.abort(new Error("cancelled")), 200);
      await assert.rejects(speaker.speak({ text, voice: "af_heart", speed: 1 }, cancel.signal), /cancelled/);
      assert(performance.now() - started < 3_000);
    }
    delete process.env.FAKE_VOICE;
    assert((await speaker.speak({ text: "Fine.", voice: "af_heart", speed: 1 })).samples.length > 0);
  });

  it("changes over to another model from the next line on", async () => {
    let model = "one";
    const speaker = new Speaker(new URL("./fake-voice.ts", import.meta.url), async () => ({ state: "ready", plan: { model }, entry: { outputRights: model === "one" ? "cleared" : "temp" } }));
    after(() => speaker.close());
    const say = () => speaker.speak({ text: "Fine.", voice: "af_heart", speed: 1 });
    assert.equal((await say()).outputRights, "cleared");
    model = "two";
    const { samples, outputRights } = await say();
    assert(samples.length > 0 && outputRights === "temp");
  });

  describe("take along what they started", { skip: process.platform === "win32" && "Windows has no groups, and `taskkill` is tested on its own." }, () => {
    const line = (text: string) => ({ text, voice: "af_heart", speed: 1 });
    const isAlive = (pid: number): boolean => {
      try {
        return process.kill(pid, 0);
      } catch {
        return false;
      }
    };
    /** Whatever a failed test leaves would keep the whole run from ending. */
    const read = async (file: string): Promise<number[]> => {
      const pids = (await readFile(file, "utf8")).split(" ").map(Number);
      after(() => pids.filter(isAlive).forEach((pid) => process.kill(pid, "SIGKILL")));
      assert(pids.length === 2 && pids.every(isAlive), "Both are at work.");
      return pids;
    };
    /** A voice at work, and the numbers of its process and of the program that one started. */
    const atWork = async () => {
      const file = join(await scratch(), "pids");
      process.env.FAKE_VOICE_PIDS = file;
      const speaker = new Speaker(new URL("./fake-voice.ts", import.meta.url));
      after(() => speaker.close());
      await speaker.warm().finally(() => delete process.env.FAKE_VOICE_PIDS);
      return { speaker, pids: await read(file) };
    };
    const allGone = async (pids: number[]): Promise<void> => {
      for (const end = performance.now() + 5_000; pids.some(isAlive); await sleep(20)) assert(performance.now() < end, "Something is left.");
    };

    it("when they are closed", async () => {
      const { speaker, pids } = await atWork();
      await speaker.close();
      await allGone(pids);
    });

    it("when a line is cancelled", async () => {
      const { speaker, pids } = await atWork();
      await assert.rejects(speaker.speak(line("hang"), AbortSignal.timeout(100)), { name: "TimeoutError" });
      await allGone(pids);
    });

    it("when they crash", async () => {
      const { speaker, pids } = await atWork();
      await assert.rejects(speaker.speak(line("crash")), /process stopped/);
      await allGone(pids);
    });

    it("when the worker is killed", async () => {
      const file = join(await scratch(), "pids");
      const at = (path: string) => JSON.stringify(new URL(path, import.meta.url).href);
      const script = `import { Speaker } from ${at("../voice/speaker.ts")}; await new Speaker(new URL(${at("./fake-voice.ts")})).warm(); console.log("ready");`;
      const worker = spawn(process.execPath, ["--input-type=module", "-e", script], { env: { ...process.env, FAKE_VOICE_PIDS: file }, stdio: ["ignore", "pipe", "inherit"] });
      await once(worker.stdout, "data");
      const pids = await read(file);
      worker.kill("SIGKILL");
      await allGone(pids);
    });
  });

  it("speak with a warm model, and come back after a crash", { skip: !ready.voice && "The voice model isn't on this machine." }, async (test) => {
    const speaker = new Speaker();
    after(() => speaker.close());
    const time = async (text: string, voice: string): Promise<number> => {
      const started = performance.now();
      const { samples, rate } = await speaker.speak({ text, voice, speed: 1 });
      assert(samples.length / rate > 0.5);
      return performance.now() - started;
    };
    const cold = await time("You said it was a whistle-stop.", "af_heart");
    const warm = await time("That is a phone with extra steps.", "am_michael");
    test.diagnostic(`cold ${cold.toFixed(0)} ms, warm ${warm.toFixed(0)} ms`);
    await speaker.close();
    await time("Still here.", "bm_george");
    // Digits become many more sounds than letters, and the last word used to fall off the end.
    const numbers = "12345 ".repeat(38);
    const say = (text: string) => speaker.speak({ text, voice: "af_heart", speed: 1 });
    const [apple, banana] = [await say(`${numbers}apple`), await say(`${numbers}banana`)];
    assert.notDeepEqual(apple.samples, banana.samples);
    const seconds = apple.samples.length / apple.rate;
    assert(seconds > 38 * 1.5, `${seconds} seconds for 38 numbers`);
    for (const { id } of SCRATCH_VOICES) await time("Testing, one two.", id);
  });

  it("are understood by the model that listens", { skip: !(ready.voice && ready.ear) && "The voice models aren't on this machine." }, async () => {
    const [speaker, listener] = [new Speaker(), new Listener()];
    after(() => Promise.all([speaker.close(), listener.close()]));
    const { samples, rate } = await speaker.speak({ text: "The cat sat on the kitchen table.", voice: "bf_emma", speed: 1 });
    const step = rate / 16_000;
    const heard = Int16Array.from({ length: Math.floor(samples.length / step) }, (_, n) => (samples[Math.floor(n * step)] ?? 0) * 32_767);
    assert.match(await listener.hear(new Uint8Array(heard.buffer)), /cat sat on the kitchen table/i);
    assert.equal(await listener.hear(new Uint8Array(32_000)), "");
  });
});

describe("the voices of this computer", () => {
  it("speak without a download", { skip: process.platform !== "darwin" && process.platform !== "win32" && "This system has none." }, async () => {
    const plan = { adapter: "os-voice", folder: "", voices: {} };
    const speaker = new Speaker(new URL("../voice/child.ts", import.meta.url), async () => ({ state: "ready", plan, entry: { outputRights: "temp" } }));
    after(() => speaker.close());
    // Nothing in a line is a command, for a shell or for the voice.
    const say = async (voice: string, speed: number): Promise<number> => {
      const { samples, rate } = await speaker.speak({ text: "It's $HOME; \"fine\" && done.", voice, speed });
      return samples.length / rate;
    };
    const slow = await say("af_heart", 1);
    assert(slow > 0.8, `${slow} seconds`);
    assert((await say("bm_george", 1)) > 0.8);
    assert((await say("af_heart", 2)) < slow);
  });

  it("are found by their names in any language", () => {
    const list = "Reed (Englisch (UK)) en_GB    # Hello! My name is Reed.\nBad News            en_US    # Hello!\nGrandma (English (US)) en_US # Hi\nnonsense";
    assert.deepEqual(macVoices(list).map(({ name }) => name), ["Reed (Englisch (UK))", "Bad News", "Grandma (English (US))"]);
    assert.deepEqual(windowsVoice({ text: "", voice: "bm_george", speed: 1 }), { ALM_VOICE_GENDER: "Male", ALM_VOICE_CULTURE: "en-GB", ALM_VOICE_RATE: "0" });
    assert.deepEqual([0.5, 2].map((speed) => windowsVoice({ text: "", voice: "af_heart", speed }).ALM_VOICE_RATE), ["-6", "6"]);
  });

  it("run with an environment of their own, and stop when they are told to", async () => {
    const script = "process.stdin.on('data', (text) => process.stdout.write(process.env.ALM_VOICE_FILE + text))";
    assert.equal((await runProgram(process.execPath, ["-e", script], { env: { ALM_VOICE_FILE: "é " }, input: "ü" })).toString(), "é ü");
    assert.equal(process.env.ALM_VOICE_FILE, undefined);
    await assert.rejects(runProgram(process.execPath, ["-e", "console.error('oh no'); process.exit(3)"], { input: "x".repeat(1e6) }), /stopped with 3: oh no/);
    await assert.rejects(runProgram("/no/such/program", []), { code: "ENOENT" });
    await assert.rejects(runProgram(process.execPath, ["-e", "setInterval(() => {}, 1000)"], { signal: AbortSignal.timeout(100) }), { name: "TimeoutError" });
  });

  it("come as a WAV, whatever else is in it", () => {
    const sound: Sound = { rate: 24_000, samples: Float32Array.from([0, 0.5, -0.5, 0.25]) };
    const wav = toWav(sound);
    const extra = Buffer.from("LIST\x03\0\0\0abc\0", "latin1");
    for (const file of [wav, Buffer.concat([wav.subarray(0, 12), extra, wav.subarray(12)])]) {
      const { rate, samples } = fromWav(file);
      assert.equal(rate, 24_000);
      assert.deepEqual([...samples].map((value) => Math.round(value * 100) / 100), [0, 0.5, -0.5, 0.25]);
    }
    assert.throws(() => fromWav(Buffer.from("not a wav at all, really")));
  });
});

describe("what a model is given", () => {
  it("is a voice of its own for each of ALM's, or the nearest", () => {
    const voices = { af_heart: "p1", am_puck: "p2" };
    assert.deepEqual(["af_heart", "am_puck", "bm_george", "bf_emma"].map((id) => voiceFor(voices, id)), ["p1", "p2", "p2", "p1"]);
    assert.equal(voiceFor({}, "af_heart"), undefined);
  });

  it("is a Kokoro voice that has a file, whatever a line asks for", () => {
    const files = new Set(["af_heart.bin", "bm_lewis.bin", "mine.bin"]);
    assert.equal(kokoroVoice({ af_heart: "mine" }, files, "am_puck"), "mine");
    assert.deepEqual(["bm_lewis", "am_puck", "../../escape"].map((id) => kokoroVoice({}, files, id)), ["bm_lewis", "af_heart", "af_heart"]);
    assert.equal(kokoroVoice({ af_heart: "../../escape" }, files, "af_heart"), "af_heart");
    assert.throws(() => kokoroVoice({}, new Set(), "af_heart"), /none of its voices/);
  });

  it("has numbers, money and titles written out for Kokoro", () => {
    const wanted: [string, string][] = [
      ["Dr. Marlow paid $3.50 at 4:05.", "Doctor Marlow paid 3 dollars and 50 cents at 4 oh 5."],
      ["In 1984, or the 1990s, or 1905.", "In 19 84, or the 19 90s, or 19 oh 5."],
      ["£1.01, $1 and $5 million", "1 pound and 1 penny, 1 dollar and 5 million dollars"],
      ["12:00 (noon)", "12 o'clock «noon»"],
      ["3-4 of 2,500 is 0.12", "3 to 4 of 2500 is 0 point 1 2"],
    ];
    for (const [text, prepared] of wanted) assert.equal(prepare(text), prepared);
  });

  it("is refused by Kokoro when it is too long, and leaves out sounds it doesn't know", () => {
    const vocabulary = { $: 0, a: 43, " ": 16 };
    assert.deepEqual(kokoroTokens("a?a a", vocabulary), [0, 43, 43, 16, 43, 0]);
    assert.equal(kokoroTokens("a".repeat(510), vocabulary).length, 512);
    assert.throws(() => kokoroTokens("a".repeat(511), vocabulary), TooLong);
  });

  it("has a pause between all sounds for Piper, and pairs where it has them", () => {
    const map = { "^": [1], _: [0], $: [2], a: [14], ɪ: [74], c: [16], "\u0327": [140], aɪ: [161] };
    assert.deepEqual(piperIds("aɪa?ç", map), [1, 0, 161, 0, 14, 0, 16, 0, 140, 0, 2]);
  });

  it("comes from another program that knows how words sound, with the punctuation where it was", async () => {
    const folder = await scratch();
    assert.throws(() => new Phonemizer(undefined), /phonemizer, and it isn't installed/);
    assert.throws(() => new Phonemizer(folder), /phonemizer, and it isn't installed/);
    // Stands in for eSpeak NG. It says each word backwards, and "crash" ends it.
    await writeFile(join(folder, "phonemizer.mjs"), `import { writeSync } from "node:fs";
    console.log("loading");
    export async function phonemize(text, language) {
      console.log("{ a stray line");
      process.stdout.write("and half of one");
      if (text === "garble") writeSync(1, "not an answer\\n");
      if (text === "null") writeSync(1, "null\\n");
      if (text === "crash") process.exit(3);
      if (text === "fail") throw new Error("no such word");
      return [language, ...text.split(" ").map((word) => [...word].reverse().join(""))];
    }`);
    const phonemizer = new Phonemizer(folder);
    after(() => phonemizer.close());
    assert.equal(await phonemizer.withMarks("one two, three… “four”", "x"), "x eno owt, x eerht… “x ruof”");
    assert.equal(await kokoroPhonemes("bar (pin)", "af_heart", phonemizer), "en-us ɹab «en-us nip»");
    assert.equal(await kokoroPhonemes("bar", "bf_emma", phonemizer), "en ɹab");
    await assert.rejects(phonemizer.withMarks("fail", "x"), /no such word/);
    await assert.rejects(phonemizer.withMarks("crash", "x"), /The phonemizer stopped/);
    assert.equal(await phonemizer.withMarks("back", "x"), "x kcab");
    for (const text of ["garble", "null"]) {
      await assert.rejects(phonemizer.withMarks(text, "x"), /an answer that ALM can't read/);
      assert.equal(await phonemizer.withMarks("back", "x"), "x kcab");
    }
  });

  it("comes back from Whisper without what nobody said", () => {
    assert.equal(onlyWords(" [BLANK_AUDIO]"), "");
    assert.equal(onlyWords(" (music) Hello  there. ♪ "), "Hello there.");
  });
});
