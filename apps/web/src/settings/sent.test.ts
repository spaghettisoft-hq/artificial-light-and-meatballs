import { describe, expect, it } from "vitest";
import { PROVIDERS, type ProviderInfo } from "../protocol/providers";
import { sentTo, worksOf } from "./sent";

const info = (id: string): ProviderInfo => PROVIDERS.get(id) ?? expect.fail(`There is no ${id}.`);

describe("what leaves this computer", () => {
  it("is said for everybody online, and nobody online is called local", () => {
    for (const one of PROVIDERS.values()) {
      expect(worksOf(one), one.id).not.toEqual([]);
      expect(sentTo(one).startsWith(one.isLocal ? "Runs on this computer." : `Online. ${one.label} is sent `), one.id).toBe(true);
    }
  });

  it("names photos of real people for everybody who draws or films with them", () => {
    for (const id of ["codex", "google", "higgsfield", "fal"]) expect(sentTo(info(id)), id).toMatch(/photos/);
    for (const id of ["openai", "gemini-api", "elevenlabs"]) expect(sentTo(info(id)), id).not.toMatch(/photo|picture/);
  });

  it("can be about the one thing somebody is chosen for", () => {
    expect(sentTo(info("google"), "Gemini", ["write"])).toBe("Online. Gemini is sent ideas, scripts and notes. Nothing from a Private film.");
    expect(sentTo(info("google"), "Gemini", ["draw"])).not.toMatch(/scripts/);
  });

  it("says that ChatGPT sees photos of people also when somebody else draws", () => {
    expect(sentTo(info("google"), "Gemini", ["draw"])).toMatch(/ChatGPT is shown photos of people too/);
    expect(sentTo(info("codex"), "ChatGPT", ["draw"])).not.toMatch(/too/);
    expect(sentTo(info("google"), "Gemini", ["write"])).not.toMatch(/ChatGPT/);
  });
});
