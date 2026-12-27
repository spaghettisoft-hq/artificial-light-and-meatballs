import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { newId } from "../protocol";
import type { Ask, AskAnswer } from "../protocol/splicey";
import type { ToolEntry } from "../protocol/tools";
import { executeUiAction, startUiAgent } from "../splicey/agent";
import { controlsNow } from "../splicey/controls";
import { Hands } from "../splicey/hands";
import { lookAround } from "../splicey/map";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import Settings from "./Settings";

let studio: FakeStudio;
let store: Store;
const database = `tools-${newId()}`;

// What main.tsx does, before anything renders.
beforeAll(startUiAgent);
beforeEach(async () => {
  localStorage.clear();
  studio = new FakeStudio();
  store = await Store.open({ database, api: new Api(studio.fetch) });
  store.start();
  render(
    <StoreProvider store={store}>
      <Settings />
    </StoreProvider>,
  );
  await screen.findByRole("region", { name: "On this computer" });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  store.close();
});

const press = (name: string | RegExp) => userEvent.click(screen.getByRole("button", { name }));
const group = (name: string) => within(screen.getByRole("radiogroup", { name }));
const chosen = (name: string) => group(name).getAllByRole<HTMLInputElement>("radio").find((each) => each.checked)?.closest("label")?.textContent;
const ear = () => screen.getByRole<HTMLInputElement>("checkbox", { name: /Whisper, small dictation/ });
const posts = () => studio.requests.filter((each) => each.startsWith("POST /api/tools"));
/** What the worker says about an entry. */
const say = (id: string, now: Partial<ToolEntry>) =>
  act(() => void studio.setTools({ entries: studio.tools.entries.map((entry) => (entry.id === id ? ({ ...entry, ...now } as ToolEntry) : entry)), ...(now.installed && { wanted: studio.tools.wanted.filter((each) => each !== id) }) }));

it("says what everything weighs and on whose terms, and downloads nothing by itself", async () => {
  expect(screen.getByText("Downloads 391 MB.")).toBeTruthy();
  expect(ear().checked).toBe(false);
  expect(screen.getAllByRole<HTMLAnchorElement>("link", { name: "Apache-2.0, the license of Kokoro" })[0]?.href).toBe("https://example.com/kokoro-82m");
  expect(screen.getByText("Piper voice by the University of Edinburgh.")).toBeTruthy();
  expect(group("Dictation").getByRole("radio", { name: /My own ear.*Added by you/ })).toBeTruthy();
  expect([chosen("Voice"), chosen("Dictation")]).toEqual(["KokoroRecommended", "Whisper, smallRecommended"]);
  expect(screen.queryByText(/cloud/i)).toBeNull();
  expect(posts()).toEqual([]);
});

it("takes the recommended ones with one press, and dictation only when asked", async () => {
  await press("Accept Recommended Defaults");
  await waitFor(() => expect(studio.tools.wanted).toEqual(["ffmpeg", "espeak-phonemizer", "kokoro-82m"]));
  expect(studio.tools).toMatchObject({ decided: true, selection: { tts: "recommended", stt: "none" } });

  await userEvent.click(ear());
  await press("Accept Recommended Defaults");
  await waitFor(() => expect(studio.tools.wanted).toContain("whisper-base"));
  expect(studio.tools.selection).toEqual({ tts: "recommended", stt: "recommended" });
});

it("goes on with Parakeet where that was here before Whisper took its place", async () => {
  // Where it is installed, the server still says that it is the one, and Whisper isn't.
  say("parakeet-tdt-0.6b", { recommended: true, installed: true, status: "installed" });
  say("whisper-base", { recommended: false });
  await waitFor(() => expect(chosen("Dictation")).toBe("ParakeetRecommended"));
  expect(screen.getByRole<HTMLInputElement>("checkbox", { name: /Parakeet dictation/ }).checked).toBe(true);
  await press("Accept Recommended Defaults");
  await waitFor(() => expect(studio.tools.wanted).toEqual(["ffmpeg", "espeak-phonemizer", "kokoro-82m"]));
  expect(studio.tools.selection).toEqual({ tts: "recommended", stt: "recommended" });
});

it("leaves a model of their own alone when they accept the rest", async () => {
  await userEvent.click(group("Dictation").getByRole("radio", { name: /My own ear/ }));
  await waitFor(() => expect(studio.tools.selection.stt).toBe("my-ear"));
  await press("Accept Recommended Defaults");
  await waitFor(() => expect(studio.tools.wanted).toContain("kokoro-82m"));
  expect(studio.tools.selection).toEqual({ tts: "recommended", stt: "my-ear" });
});

it("says for every kind of model what its code, its weights and its sounds are under, and which computer it is for", async () => {
  const license = (spdx: string) => ({ spdx, url: `https://example.com/${spdx}` });
  const model = (id: string, kind: ToolEntry["kind"], name: string, more: Partial<ToolEntry>) =>
    ({ id, kind, version: "1", name, description: "", recommended: false, requires: [], sizeBytes: 1_000_000, license: { name: "MIT" }, codeLicense: license("MIT"), weightLicense: license("MIT"), outputRights: "cleared", hardware: { tiers: ["cpu"] }, fits: true, custom: false, installed: false, status: "idle", ...more }) as ToolEntry;
  act(() => void studio.setTools({
    entries: [
      ...studio.tools.entries,
      model("band", "music", "Band", { recommended: true, hardware: { tiers: ["apple-silicon-16gb", "gpu-vram-8gb"] }, missingPack: "packs/band/pack.json" }),
      model("choir", "music", "Choir", { weightLicense: license("CC-BY-NC-4.0"), outputRights: "temp", fits: false, hardware: { tiers: ["gpu-vram-24gb"] } }),
      model("foley", "sfx_text", "Foley", {}),
    ],
  }));
  const music = await screen.findByRole("radiogroup", { name: "Music" });
  expect(within(music).getByRole<HTMLInputElement>("radio", { name: /Band/ }).checked).toBe(true);
  expect(within(music).getByRole("link", { name: "MIT, the license of Choir’s code" })).toBeTruthy();
  expect(within(music).getByRole("link", { name: "CC-BY-NC-4.0, the license of Choir’s model" })).toBeTruthy();
  expect(within(music).getByText("Not for a public film")).toBeTruthy();
  expect(within(music).getByText("Too large for this computer")).toBeTruthy();
  expect(within(music).getByText("For a Mac with Apple silicon and 16 GB, or a graphics card by NVIDIA with 8 GB")).toBeTruthy();
  expect(within(music).getByText("packs/band/pack.json")).toBeTruthy();
  expect(group("Sound Effects").getByText("Cleared for a public film")).toBeTruthy();
  expect(within(screen.getByRole("group", { name: "Lip-Sync" })).getByText(/^No model that moves lips/)).toBeTruthy();

  // The recommended ones are FFmpeg and a voice. Music is large, and comes only when he asks for it.
  await press("Accept Recommended Defaults");
  await waitFor(() => expect(studio.tools.wanted).toEqual(["ffmpeg", "espeak-phonemizer", "kokoro-82m"]));
  await userEvent.click(within(music).getByRole("radio", { name: /Choir/ }));
  await waitFor(() => expect(studio.tools.selection).toEqual({ tts: "recommended", stt: "none", music: "choir" }));
});

it("skips local models, and stops the ones that were still coming", async () => {
  await press("Accept Recommended Defaults");
  await waitFor(() => expect(studio.tools.wanted).toHaveLength(3));
  await press("Skip local models");
  await waitFor(() => expect(studio.tools.wanted).toEqual(["ffmpeg"]));
  expect(studio.tools.selection).toEqual({ tts: "none", stt: "none" });
  expect([chosen("Voice"), chosen("Dictation")]).toEqual(["None (Skip local models)", "None (Skip local models)"]);
  expect(screen.getByRole("button", { name: "Skip local models" }).getAttribute("aria-pressed")).toBe("true");
  expect(store.tools.speaks).toBe(false);

  // The next start knows it before the studio answers, so it asks for no voice.
  studio.isDown = true;
  const next = await Store.open({ database, api: new Api(studio.fetch) });
  expect(next.tools.speaks).toBe(false);
  next.close();
});

it("shows one from the press to the end, with a way out and another try", async () => {
  const voice = group("Voice");
  await userEvent.click(voice.getByRole("radio", { name: "Piper" }));
  await waitFor(() => expect(studio.tools.selection.tts).toBe("piper-onnx"));
  expect(studio.tools.wanted, "To choose one downloads nothing.").toEqual([]);

  await press("Download Piper");
  await voice.findByText("Waiting");
  say("piper-onnx", { status: "downloading", doneBytes: 19_250_000, totalBytes: 77_000_000 });
  await voice.findByText("19 MB of 77 MB, 25%");
  const bar = screen.getByRole<HTMLProgressElement>("progressbar", { name: "Downloading Piper" });
  expect(bar.value / bar.max).toBe(0.25);

  await press("Cancel Piper");
  await voice.findByRole("button", { name: "Download Piper" });
  expect(studio.tools.wanted).toEqual(["espeak-phonemizer"]);

  say("piper-onnx", { status: "error", error: "Piper stopped downloading. Try again, and it carries on from there." } as Partial<ToolEntry>);
  await voice.findByText(/^Piper stopped downloading/);
  await press("Try again to download Piper");
  await waitFor(() => expect(studio.tools.wanted).toContain("piper-onnx"));
  say("piper-onnx", { status: "installed", installed: true });
  await voice.findByText("Installed");
});

it("goes back to what holds when a choice doesn't arrive", async () => {
  studio.isDown = true;
  await userEvent.click(group("Voice").getByRole("radio", { name: "Piper" }));
  await waitFor(() => expect(store.notice?.text).toMatch(/can’t be reached/));
  await waitFor(() => expect(chosen("Voice")).toBe("KokoroRecommended"));
});

it("leaves all of it to the director, whichever way Splicey tries", async () => {
  // There is no layout here, so everything is on the screen.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 50, 50));
  act(() => void studio.setTools({ wanted: ["kokoro-82m", "whisper-base"] }));
  say("kokoro-82m", { status: "downloading", doneBytes: 1, totalBytes: 2 });
  say("piper-onnx", { status: "error", error: "It stopped." } as Partial<ToolEntry>);
  await screen.findByRole("button", { name: "Try again to download Piper" });
  const region = screen.getByRole("region", { name: "On this computer" });
  const buttons = within(region).getAllByRole("button");
  const inputs = [...within(region).getAllByRole<HTMLInputElement>("radio"), ear()];
  const stood = inputs.map(({ checked }) => checked);
  const names = buttons.map((each) => each.getAttribute("aria-label") ?? each.textContent ?? "");
  expect(names).toEqual(expect.arrayContaining(["Accept Recommended Defaults", "Skip local models", "Cancel Kokoro", "Cancel Whisper, small", "Try again to download Piper", "Download FFmpeg"]));

  // Through the UI SDK, by `snapshot` and `act`.
  const { controls } = controlsNow();
  for (const name of names) {
    const control = controls.find(({ label }) => label === name);
    expect(control, name).toMatchObject({ onlyDirector: expect.any(String), actions: [] });
    const ref = control?.ref ?? "";
    expect(await executeUiAction({ ref, action: "press" }), name).toEqual({ isDone: false, says: `Only the director can do this: ${control?.onlyDirector}` });
    expect(await executeUiAction({ ref, action: "setValue", args: [true] }), name).toMatchObject({ isDone: false });
  }
  // It doesn't know a plain input, and so has no way to one.
  for (const input of inputs) {
    const name = input.labels?.[0]?.textContent ?? "";
    expect(controls.some(({ label }) => label === name), name).toBe(false);
    for (const step of [{ ref: name, action: "press" }, { ref: name, action: "setValue", args: [true] }]) expect(await executeUiAction(step), name).toMatchObject({ isDone: false });
  }

  // Splicey's hands do find an input, on the map of the screen.
  const seen = [...lookAround(store).seen.values()];
  const nameOf = (element: Element) => seen.find((each) => each.element === element)?.thing.name ?? "";
  for (const element of [...buttons, ...inputs]) expect(seen.find((each) => each.element === element)?.thing, element.outerHTML).toMatchObject({ isFinal: true });
  const answers: AskAnswer[] = [];
  vi.spyOn(store.api, "takeAsk").mockResolvedValue();
  vi.spyOn(store.api, "answerAsk").mockImplementation(async (_, { answer }) => void answers.push(answer));
  const hands = new Hands(store, { page: "me", told: () => ({ words: "Yes, do it.", known: { map: undefined, replies: [] } }), point: () => undefined, did: () => undefined });
  const piper = group("Voice").getByRole("radio", { name: "Piper" });
  const none = group("Dictation").getByRole("radio", { name: /^None/ });
  const tried = [ear(), piper, none].map(nameOf);
  for (const [index, name] of tried.entries()) {
    const ask: Ask = { do: "press", name };
    act(() => store.asks.hear({ id: `ask-${index}`, jobId: "job", page: "me", ask }));
    await waitFor(() => expect(answers).toHaveLength(index + 1), { timeout: 5_000 });
    expect(answers[index], name).toMatchObject({ isDone: false, says: expect.stringContaining("Only the director can press that") });
  }
  hands.close();
  expect(inputs.map(({ checked }) => checked)).toEqual(stood);
  expect(posts()).toEqual([]);

  // The director's own finger still does all of it.
  // Whisper is on its way, so its box was ticked.
  await userEvent.click(ear());
  expect(ear().checked).toBe(false);
  await userEvent.click(piper);
  await waitFor(() => expect(studio.tools.selection.tts).toBe("piper-onnx"));
  await press("Try again to download Piper");
  await waitFor(() => expect(studio.tools.wanted).toContain("piper-onnx"));
  await press("Cancel Piper");
  await waitFor(() => expect(studio.tools.wanted).not.toContain("piper-onnx"));
  await press("Skip local models");
  await waitFor(() => expect(studio.tools.selection).toEqual({ tts: "none", stt: "none" }));
  await press("Accept Recommended Defaults");
  await waitFor(() => expect(studio.tools.selection).toEqual({ tts: "recommended", stt: "none" }));
});
