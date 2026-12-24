import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { KOKORO, modelFolder } from "../voice/model.ts";
import { cleanUp } from "../voice/sound.ts";
import { Speaker } from "../voice/speaker.ts";
import { SCRATCH_VOICES } from "../voice/voices.ts";
import { halve, sentences, spokenWords } from "../voice/words.ts";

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
    const { samples: kept } = cleanUp({ samples, rate: 24_000 });
    assert(kept.length > 12_000 && kept.length < 12_000 + 24_000 * 0.12, `${kept.length}`);
    assert.equal(cleanUp({ samples: new Float32Array(100), rate: 24_000 }).samples.length, 0);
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

  const here = existsSync(join(modelFolder(), KOKORO.name, "onnx/model.onnx"));
  it("speak with a warm model, and come back after a crash", { skip: !here && "The voice model isn't on this machine." }, async (test) => {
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
});
