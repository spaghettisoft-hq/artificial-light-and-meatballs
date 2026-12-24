import { afterEach, beforeEach, expect, it } from "vitest";
import { claimSpeakers, lendToMicrophone } from "./audio-session";

const session = { type: "auto" };
beforeEach(() => Object.defineProperty(navigator, "audioSession", { configurable: true, value: session }));
afterEach(() => Reflect.deleteProperty(navigator, "audioSession"));

it("lends the session to the microphone after a film, and gives it back", () => {
  claimSpeakers();
  expect(session.type).toBe("playback");
  const giveBack = lendToMicrophone();
  expect(session.type).toBe("auto");
  giveBack();
  expect(session.type).toBe("playback");
});

it("doesn't cut him off when a film starts while he talks", () => {
  session.type = "auto";
  const giveBack = lendToMicrophone();
  claimSpeakers();
  expect(session.type).toBe("auto");
  giveBack();
  expect(session.type).toBe("playback");
});

it("stays with the microphone while he stops and goes right on", () => {
  claimSpeakers();
  const first = lendToMicrophone();
  const second = lendToMicrophone();
  first();
  expect(session.type).toBe("auto");
  second();
  expect(session.type).toBe("playback");
});

it("does nothing where there is no such thing", () => {
  Reflect.deleteProperty(navigator, "audioSession");
  claimSpeakers();
  lendToMicrophone()();
});
