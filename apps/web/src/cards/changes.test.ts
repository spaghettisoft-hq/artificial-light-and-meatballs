// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { Beat, Scene } from "../story/read";
import { askAbout, changesIn } from "./changes";

const beat = (speaker: string, line: string, action = ""): Beat => ({ data: { speaker, line, action } }) as unknown as Beat;
const BEATS = [beat("Dale Kroft", "", "Felt thumb presses the talk button."), beat("Dale Kroft", "Forty-one was great. Over.", "Lips barely moving.")];
const NOTHING = { kinds: [], isUnclear: false, lines: [], acts: [], cuts: [], adds: [], sees: [], voices: [], paces: [] };

describe("what comes of what he said", () => {
  it("is nothing when he likes it, and says so when nobody could tell", () => {
    expect(changesIn("none", BEATS)).toEqual(NOTHING);
    expect(changesIn("None.\nline 2: No.", BEATS)).toEqual(NOTHING);
    expect(changesIn("unclear", BEATS)).toEqual({ ...NOTHING, isUnclear: true });
  });

  it("reads each kind of change", () => {
    const answer = ["words, picture, voice", "line 2: Forty-one was a great number. Over.", "act 1: His thumb presses the button in the app.", "cut 1", "add 2 Senator Hollis: Out: at second.", "picture: A phone, and not a radio.", "camera: Close-up on the hand", "voice Dale Kroft: Lewis, 0.9"].join("\n");
    expect(changesIn(answer, BEATS)).toEqual({
      kinds: ["words", "picture", "voice"], isUnclear: false,
      lines: [{ number: 2, text: "Forty-one was a great number. Over." }], acts: [{ number: 1, text: "His thumb presses the button in the app." }], cuts: [1],
      adds: [{ after: 2, speaker: "Senator Hollis", text: "Out: at second.", action: "" }], sees: [], paces: [], picture: "A phone, and not a radio.", camera: "Close-up on the hand", voices: [{ name: "Dale Kroft", voice: "Lewis", speed: 0.9 }],
    });
  });

  it("goes by what was written, and what somebody does is seen as well", () => {
    expect(changesIn("words\nact 2: He looks at the phone.", BEATS).kinds).toEqual(["words", "picture"]);
    expect(changesIn("picture\nline 2: Shorter.", BEATS).kinds).toEqual(["words"]);
    // It said that something changes, and nothing did. That must not light Ready.
    expect(changesIn("words", BEATS)).toEqual({ ...NOTHING, isUnclear: true });
    expect(changesIn("I think you want it shorter.", BEATS).isUnclear).toBe(true);
    expect(changesIn("", BEATS).isUnclear).toBe(true);
  });

  it("reads other words for what we see, and a pace for one line", () => {
    const answer = changesIn("picture, voice\nsee: holds up a cue card > holds up a phone\npace 2: 0.85\npace 9: 0.5", BEATS);
    expect(answer).toMatchObject({ kinds: ["words", "picture", "voice"], sees: [{ old: "holds up a cue card", text: "holds up a phone" }], paces: [{ number: 2, pace: 0.85 }] });
  });

  it("never puts what they do into what they say", () => {
    // Copied from the scene it was given.
    expect(changesIn("words\nline 2: Forty-one was fantastic. Over. (Lips barely moving.)", BEATS)).toMatchObject({ kinds: ["words"], lines: [{ number: 2, text: "Forty-one was fantastic. Over." }], acts: [] });
    expect(changesIn("words\nline 2: Forty-one was great. (He whispers it.)", BEATS)).toMatchObject({ lines: [{ number: 2, text: "Forty-one was great." }], acts: [{ number: 2, text: "He whispers it." }] });
    expect(changesIn("words\nadd 2 Dale Kroft: Don’t tell my wife. (Lips barely moving.)", BEATS).adds).toEqual([{ after: 2, speaker: "Dale Kroft", text: "Don’t tell my wife.", action: "" }]);
    expect(changesIn("words\nline 1: (silent) (Felt thumb presses the talk button.)", BEATS).lines).toEqual([{ number: 1, text: "" }]);
  });

  it("takes the last word when it thinks better of something", () => {
    const answer = changesIn("words, voice\nline 2: One.\nvoice Dale Kroft: Nicole, 0.9\nWait, he is a man.\nline 2: Two.\nvoice Dale Kroft: Lewis, 0.9", BEATS);
    expect([answer.lines, answer.voices]).toEqual([[{ number: 2, text: "Two." }], [{ name: "Dale Kroft", voice: "Lewis", speed: 0.9 }]]);
  });

  it("copes with an answer that is a little off", () => {
    const answer = changesIn("words\nLine 2: Dale Kroft: Shorter. Over.\nact 2: (none)\nline 7: Nobody says this.\nadd 9 Dale: Nor this.\nvoice Dale Kroft: Lewis, fast", BEATS);
    expect(answer).toMatchObject({ lines: [{ number: 2, text: "Shorter. Over." }], acts: [{ number: 2, text: "" }], adds: [], voices: [{ name: "Dale Kroft", voice: "Lewis", speed: 1 }] });
    expect(changesIn("voice\nvoice Dale Kroft: Lewis, 40", BEATS).voices[0]?.speed).toBe(1.5);
  });
});

it("asks with the scene as it is on his screen", () => {
  const scene = { data: { title: "Under Kroft Podium", action: "" } } as unknown as Scene;
  expect(askAbout({ scene, number: 2, beats: BEATS, camera: "Close, low", voices: new Map([["Dale Kroft", "Michael"]]), said: " This is a phone. ", marks: [{ number: 1, what: "a circle in the middle, low" }] })).toBe(
    ["Scene 2, “Under Kroft Podium”.", "Camera: Close, low", "1. Dale Kroft [voice: Michael]: (silent) (Felt thumb presses the talk button.)", "2. Dale Kroft [voice: Michael]: Forty-one was great. Over. (Lips barely moving.)", "", "The director says: “This is a phone.”", "While they said it they drew mark 1: a circle in the middle, low."].join("\n"),
  );
  expect(askAbout({ scene, number: 2, product: { name: "Whistle-Stop", text: "An app on a phone for short private videos." }, beats: [], camera: "", voices: new Map(), limits: ["- Never shown or said: smoking."], said: "Our app.", marks: [] })).toBe("The film is for Whistle-Stop: An app on a phone for short private videos.\n- Never shown or said: smoking.\nScene 2, “Under Kroft Podium”.\n\nThe director says: “Our app.”");
  // He is faster than the answer to what he said before.
  expect(askAbout({ scene, number: 2, beats: [], camera: "", voices: new Map(), said: "And shorter.", marks: [], before: ["Make it funny."] })).toBe("Scene 2, “Under Kroft Podium”.\nWhat you answered to “Make it funny.” isn't in it yet, and counts.\n\nThe director says: “And shorter.”");
});
