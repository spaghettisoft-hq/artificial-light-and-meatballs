import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { newId } from "../protocol";
import { PROVIDERS } from "../protocol/providers";
import type { ModelStanding } from "../protocol/settings";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import { setTheme } from "../theme/theme";
import { sentTo } from "./sent";
import Settings from "./Settings";
import { forget } from "./undo";
import "./popovers.test-support";
import { nameOf } from "./who";
import { standingOf, versionOf, weekOf } from "./words";

const KEY = "sk-made-up-0123456789";
let studio: FakeStudio;
let database: string;
const opened: Store[] = [];
const openStore = async () => {
  const store = await Store.open({ database, api: new Api(studio.fetch) });
  opened.push(store);
  return store;
};
const show = async () => {
  const store = await openStore();
  store.start();
  render(
    <StoreProvider store={store}>
      <Settings />
    </StoreProvider>,
  );
  await waitFor(() => expect(studio.requests).toContain("GET /api/settings"));
  await waitFor(() => expect(store.tools.now).not.toBeNull());
  return store;
};
const model = (vendor: string, name: string, state: ModelStanding["state"] = "ready"): ModelStanding => ({ vendor, model: name, state, until: null });
/** ChatGPT is signed in on this computer, and nobody else. */
const onlyChatGpt = () => studio.set({}, { models: [model("openai", "gpt-6.2-astra")] });
const patches = () => studio.requests.filter((each) => each === "PATCH /api/settings").length;
const word = (id: string) => document.querySelectorAll<HTMLButtonElement>(`.film-words [data-word="${id}"]`);
const words = (id: string) => [...word(id)].map((each) => each.textContent);
const openWord = async (id: string, title: string) => {
  const button = word(id)[0];
  if (!button) throw new Error(`There is no word for ${id}.`);
  await userEvent.click(button);
  return within(await screen.findByLabelText(title, { selector: "[role=dialog]" }));
};
const go = (name: string) => userEvent.click(within(screen.getByRole("navigation", { name: "Settings" })).getByRole("button", { name: new RegExp(`^${name}`) }));
// A row's button is named by its setting alone, and a label is cheaper to look for than a role.
const row = (name: string) => screen.getByLabelText<HTMLButtonElement>(name, { selector: "button.row-button" });
const region = (name: string) => within(screen.getByLabelText(name, { selector: "section" }));
const search = () => screen.getByRole("searchbox", { name: "Search settings" });
const filter = (name: string) => within(screen.getByRole("navigation", { name: "Settings" })).getByRole("button", { name: new RegExp(`^${name}`) });

beforeEach(() => {
  localStorage.clear();
  setTheme("studio-dark");
  forget();
  studio = new FakeStudio();
  database = `settings-${newId()}`;
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
  for (const store of opened.splice(0)) store.close();
});

describe("the paragraph", () => {
  it("says how a film is made with whoever is connected, and leaves the setting as it is", async () => {
    onlyChatGpt();
    await show();
    await waitFor(() => expect(words("writers")).toEqual(["ChatGPT"]));
    expect(document.querySelector(".film-words")?.textContent).toBe(
      "Develop scripts with ChatGPT in the writers’ room, then have ChatGPT edit the final script. Make the rough cut: generate images with ChatGPT and voices with Kokoro. You approve every price before the final video is made with Add a video generator.",
    );
    // The default names all three, and looking at them changes nothing.
    expect(studio.settings.settings.writers).toEqual(["anthropic", "openai", "google"]);
    expect(patches()).toBe(0);
  });

  it("starts with nobody, and says what to add", async () => {
    await show();
    expect(document.querySelector(".film-words")?.textContent).toMatch(/^Develop scripts with Add a writer in the writers’ room\. Make the rough cut: generate images with Add an image generator/);
    expect(within(screen.getByRole("navigation", { name: "Settings" })).getAllByRole("img", { name: "Needs attention" }).length).toBeGreaterThan(0);
  });

  it("has one to three writers, each in a seat, and the room says that one is enough", async () => {
    studio.set({}, { models: [model("openai", "gpt-6.2-astra"), model("anthropic", "claude-opus-5-5"), model("google", "gemini-4-neon", "signIn")] });
    await show();
    await waitFor(() => expect(words("writers")).toEqual(["Claude", "ChatGPT"]));
    const room = await openWord("writers", "Writers’ room");
    expect(room.getByText("2 of 3 seats filled. You can start with two.")).toBeTruthy();
    expect(room.getByRole("button", { name: "Seat 3: empty. Add a writer" })).toBeTruthy();

    // Gemini isn't signed in, so its seat is where one signs in.
    await userEvent.click(room.getByRole("button", { name: "Seat 3: empty. Add a writer" }));
    expect(room.getByText("Choose a writer for seat 3")).toBeTruthy();
    expect(room.getByRole<HTMLInputElement>("radio", { name: "Gemini" }).disabled).toBe(true);
    await userEvent.click(room.getByRole("button", { name: "Sign in: Gemini" }));
    expect(room.getByText("Sign in to Gemini on this computer")).toBeTruthy();
    act(() => void studio.set({}, { models: [model("openai", "gpt-6.2-astra"), model("anthropic", "claude-opus-5-5"), model("google", "gemini-4-neon")] }));
    // Once it can work, it gets the seat it was signed in for.
    await waitFor(() => expect(studio.settings.settings.writers).toEqual(["anthropic", "openai", "google"]));
    await waitFor(() => expect(words("writers")).toEqual(["Claude", "ChatGPT", "Gemini"]));

    // One leaves, and the last one can't.
    await userEvent.click(room.getByRole("button", { name: "Take Claude out of the writers’ room" }));
    await userEvent.click(room.getByRole("button", { name: "Take Gemini out of the writers’ room" }));
    await waitFor(() => expect(studio.settings.settings.writers).toEqual(["openai"]));
    expect(room.queryByRole("button", { name: "Take ChatGPT out of the writers’ room" })).toBeNull();
    expect(room.getByText("1 of 3 seats filled. You can start with just one.")).toBeTruthy();
  });

  it("has ChatGPT or Gemini draw, and nobody else, and says what each is sent", async () => {
    studio.set({}, { models: [model("openai", "gpt-6.2-astra"), model("google", "gemini-4-neon")], allowances: { google: { windows: [{ usedPercent: 10, resetsAt: null, minutes: 10_080 }], drawUntil: 80 } } });
    await show();
    const images = await openWord("images", "Images");
    expect(images.getAllByRole("radio").map((each) => each.getAttribute("aria-label"))).toEqual(["ChatGPT", "Gemini", "One at a time", "Two at a time", "Three at a time", "Four at a time"]);
    expect(images.getByText("Online. Gemini is sent what each scene says and every picture that goes along, such as people, places, products and photos of real people. ChatGPT is shown photos of people too, to describe them. Nothing from a Private film.")).toBeTruthy();
    expect(images.queryByText(/Claude/)).toBeNull();
    await userEvent.click(images.getByRole("radio", { name: "Gemini" }));
    await waitFor(() => expect(studio.settings.settings.imagesBy).toBe("google"));
    expect(images.getByText("90% of the weekly Gemini allowance is left")).toBeTruthy();
    await userEvent.click(images.getByRole("radio", { name: "Two at a time" }));
    await waitFor(() => expect(studio.settings.settings.drawingsAtOnce).toBe(2));
    expect(words("images")).toEqual(["Gemini"]);
  });

  it("connects an API key and a cap right inside the picker, and then gives it the job", async () => {
    onlyChatGpt();
    const store = await show();
    const editor = await openWord("editor", "Editor");
    await userEvent.click(editor.getByRole("button", { name: "More options" }));
    await userEvent.click(editor.getByRole("button", { name: "Add API key: OpenAI API" }));
    await userEvent.type(editor.getByLabelText("API key for OpenAI API"), KEY);
    await userEvent.click(editor.getByRole("button", { name: "Connect OpenAI API" }));
    await waitFor(() => expect(studio.keys.get("openai")).toBe(KEY));
    expect(document.documentElement.outerHTML).not.toContain(KEY);
    expect(JSON.stringify([store.providers.now, { ...localStorage }])).not.toContain(KEY);
    // A key alone isn't enough, so nobody got the job yet.
    expect(studio.settings.settings.editor).toBe("anthropic");
    await userEvent.type(editor.getByLabelText("Monthly cap for OpenAI API"), "20{Enter}");
    await waitFor(() => expect(studio.caps.find(({ provider }) => provider === "openai")?.capHundredths).toBe(2000));
    await waitFor(() => expect(studio.settings.settings.editor).toBe("openai-api"));
    expect(words("editor")).toEqual(["OpenAI API"]);
  });

  it("says who makes the final video, and that connecting is all there is to do", async () => {
    await show();
    const video = await openWord("video", "Final video");
    expect(video.queryAllByRole("radio")).toEqual([]);
    expect(video.getByText(/^Every shot goes to Higgsfield/)).toBeTruthy();
    expect(video.getByText(sentTo(PROVIDERS.get("higgsfield") ?? expect.fail(), "Higgsfield", ["film"]))).toBeTruthy();
    expect(video.getByRole("button", { name: "Sign in: Higgsfield" })).toBeTruthy();
    act(() => void studio.set({}, { models: [model("higgsfield", "")] }));
    await waitFor(() => expect(words("video")).toEqual(["Higgsfield"]));
  });
});

it("changes every setting there is, and each one is there after a reload", async () => {
  studio.set({}, { models: [model("openai", "gpt-6.2-astra"), model("anthropic", "claude-opus-5-5"), model("google", "gemini-4-neon")] });
  await show();
  const editor = await openWord("editor", "Editor");
  await userEvent.click(editor.getByRole("radio", { name: "ChatGPT" }));
  await userEvent.keyboard("{Escape}");
  const images = await openWord("images", "Images");
  await userEvent.click(images.getByRole("radio", { name: "Gemini" }));
  await userEvent.click(images.getByRole("radio", { name: "One at a time" }));
  await userEvent.keyboard("{Escape}");
  const voices = await openWord("voices", "Voices");
  await userEvent.click(voices.getByRole("radio", { name: "Piper" }));
  await waitFor(() => expect(studio.tools.selection.tts).toBe("piper-onnx"));
  await userEvent.keyboard("{Escape}");

  await go("Voice control");
  await userEvent.click(row("Talk key"));
  await userEvent.click(region("Talk key").getByRole("radio", { name: /Control|Ctrl/ }));
  await userEvent.click(row("Dictation"));
  await userEvent.click(region("Dictation").getByRole("radio", { name: "Off" }));
  await userEvent.click(screen.getByRole("switch", { name: "Splicey" }));

  await go("App");
  await userEvent.click(row("Appearance"));
  await userEvent.click(region("Appearance").getByRole("radio", { name: "Parchment" }));
  await userEvent.click(row("Updates"));
  await userEvent.click(region("Updates").getByRole("radio", { name: "Nightly" }));

  const wanted = { editor: "openai", imagesBy: "google", drawingsAtOnce: 1, talkKey: "ctrl", updateChannel: "nightly" };
  await waitFor(() => expect(studio.settings.settings).toMatchObject(wanted));
  await waitFor(() => expect(studio.tools.selection).toEqual({ tts: "piper-onnx", stt: "none" }));

  // A reload, which reads all of it from the studio and this device.
  cleanup();
  await show();
  expect(words("editor")).toEqual(["ChatGPT"]);
  expect(words("images")).toEqual(["Gemini"]);
  expect(words("voices")).toEqual(["Piper"]);
  await go("Voice control");
  expect(row("Talk key").textContent).toMatch(/Control|Ctrl/);
  expect(row("Dictation").textContent).toMatch(/Off$/);
  expect(screen.getByRole<HTMLInputElement>("switch", { name: "Splicey" }).checked).toBe(false);
  await go("App");
  expect(row("Appearance").textContent).toMatch(/Parchment$/);
  expect(row("Updates").textContent).toMatch(/Nightly$/);
  expect(document.documentElement.dataset.theme).toBe("studio-parchment");
});

describe("undo", () => {
  it("sends the value from before, from the line at the bottom and with Cmd+Z", async () => {
    studio.set({}, { models: [model("openai", "gpt-6.2-astra"), model("google", "gemini-4-neon")] });
    await show();
    const images = await openWord("images", "Images");
    await userEvent.click(images.getByRole("radio", { name: "Gemini" }));
    await userEvent.click(images.getByRole("radio", { name: "Two at a time" }));
    await waitFor(() => expect(studio.settings.settings).toMatchObject({ imagesBy: "google", drawingsAtOnce: 2 }));
    await userEvent.keyboard("{Escape}");
    const said = screen.getAllByRole("status").find((each) => each.classList.contains("settings-said"));
    expect(said?.textContent).toMatch(/^Two images at a time\./);
    await userEvent.click(within(said ?? document.body).getByRole("button", { name: /Undo/ }));
    await waitFor(() => expect(studio.settings.settings.drawingsAtOnce).toBe(4));
    expect(said?.textContent).toMatch(/^Change undone\./);
    // With no field in use, Cmd+Z takes back the one before.
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("{Meta>}z{/Meta}");
    await waitFor(() => expect(studio.settings.settings.imagesBy).toBe("codex"));
  });

  it("never takes back a key or a cap, and leaves a field's own undo to it", async () => {
    await show();
    await go("Accounts");
    await userEvent.click(screen.getByRole("button", { name: "Grok: No API key" }));
    await userEvent.type(screen.getByLabelText("API key for Grok"), `${KEY}{Enter}`);
    await waitFor(() => expect(studio.keys.get("xai")).toBe(KEY));
    await userEvent.type(screen.getByLabelText("Monthly cap for Grok"), "5{Enter}");
    await waitFor(() => expect(studio.caps.find(({ provider }) => provider === "xai")?.capHundredths).toBe(500));
    const before = patches();
    (document.activeElement as HTMLElement | null)?.blur();
    await userEvent.keyboard("{Meta>}z{/Meta}{Control>}z{/Control}");
    expect([studio.keys.get("xai"), studio.caps.find(({ provider }) => provider === "xai")?.capHundredths, patches()]).toEqual([KEY, 500, before]);
  });
});

describe("search", () => {
  it("finds settings, accounts and models by plain words", async () => {
    await show();
    const found = async (query: string) => {
      await userEvent.clear(search());
      await userEvent.type(search(), query);
      return [...document.querySelectorAll(".found")].map((each) => [each.getAttribute("aria-label"), [...each.querySelectorAll(".row-button strong, .account-tile strong")].map((name) => name.textContent)]);
    };
    expect(await found("pictures")).toEqual([["Film setup", ["Images"]], ["Accounts", ["ChatGPT", "Gemini"]]]);
    expect(await found("kokoro")).toEqual([["Film setup", ["Voices"]], ["App", ["Downloads"]]]);
    expect(await found("parakeet")).toEqual([["Voice control", ["Dictation"]], ["App", ["Downloads"]]]);
    expect(await found("offline")).toEqual([["Film setup", ["Voices"]], ["Voice control", ["Dictation"]], ["Accounts", ["Ollama", "LM Studio"]], ["App", ["Downloads"]]]);
    expect(await found("nightly")).toEqual([["App", ["Updates"]]]);
    // One thing found opens by itself.
    expect(region("Updates").getByRole("radio", { name: "Nightly" })).toBeTruthy();
    // A model is found where it can be chosen, too.
    expect(await found("grok")).toEqual([["Film setup", ["Writers’ room", "Editor"]], ["Accounts", ["Grok"]]]);
    expect(await found("zebra")).toEqual([]);
    expect(screen.getByText("Nothing found for “zebra”.")).toBeTruthy();
    await userEvent.click(screen.getByRole("button", { name: "talk key" }));
    expect(search()).toHaveProperty("value", "talk key");
    expect(region("Talk key")).toBeTruthy();
    await userEvent.type(search(), "{Escape}");
    expect(search()).toHaveProperty("value", "");
  });
});

describe("filters", () => {
  it("says how many each has, and one with nothing in it can't be chosen", async () => {
    onlyChatGpt();
    await show();
    const count = (name: string) => filter(name).querySelector(".data")?.textContent;
    await waitFor(() => expect(count("Changed")).toBe("0"));
    expect(filter("Changed")).toHaveProperty("disabled", true);
    expect(filter("This device only")).toHaveProperty("disabled", false);
    await userEvent.click(filter("This device only"));
    expect(screen.getByRole("heading", { level: 2, name: "This device only" })).toBeTruthy();
    expect([...document.querySelectorAll(".found")].map((each) => each.getAttribute("aria-label"))).toEqual(["Voice control", "App"]);

    await userEvent.click(filter("Sends data online"));
    expect(row("Images")).toBeTruthy();
    expect(screen.getByRole("button", { name: "ChatGPT: Connected" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^Voices/ })).toBeNull();

    await userEvent.click(filter("May cost money"));
    expect(screen.getByRole("button", { name: "OpenAI API: No API key" })).toBeTruthy();
    expect(screen.queryByRole("button", { name: /^ChatGPT:/ })).toBeNull();

    await userEvent.click(filter("Needs attention"));
    expect(row("Final video").textContent).toContain("Add a video generator");

    act(() => void studio.set({ talkKey: "ctrl" }));
    await waitFor(() => expect(count("Changed")).toBe("1"));
    await userEvent.click(filter("Changed"));
    expect(row("Talk key")).toBeTruthy();
  });
});

describe("what each provider is sent", () => {
  it("is said for everybody online in Accounts, and nothing leaves from what runs here", async () => {
    await show();
    await go("Accounts");
    for (const info of PROVIDERS.values()) {
      const tile = screen.getByLabelText(new RegExp(`^${nameOf(info.id).replace(".", "\\.")}:`), { selector: "button" });
      await userEvent.click(tile);
      const sheet = within(screen.getByLabelText(nameOf(info.id), { selector: "section" }));
      expect(sheet.getByText(sentTo(info, nameOf(info.id))), info.id).toBeTruthy();
      expect(sheet.getByText(sentTo(info, nameOf(info.id))).textContent?.startsWith(info.isLocal ? "Runs on this computer." : "Online.")).toBe(true);
    }
    // ChatGPT is ChatGPT, and only its sign-in names the program.
    expect(screen.queryByRole("button", { name: /^(Codex|GPT):/ })).toBeNull();
  });

  it("is said in each picker, for only the job it is chosen for", async () => {
    await show();
    const room = await openWord("writers", "Writers’ room");
    expect(room.getByText("Online. Claude is sent ideas, scripts and notes. Nothing from a Private film.")).toBeTruthy();
    expect(room.queryByText(/photos of real people/)).toBeNull();
    await userEvent.click(room.getByRole("button", { name: "More options" }));
    expect(room.getAllByText("Runs on this computer. Nothing you give it leaves.")).toHaveLength(2);
  });
});

it("takes a choice back that never arrived, and says so", async () => {
  studio.set({}, { models: [model("openai", "gpt-6.2-astra")] });
  const store = await show();
  studio.isDown = true;
  const images = await openWord("images", "Images");
  await userEvent.click(images.getByRole("radio", { name: "Two at a time" }));
  await waitFor(() => expect(store.notice?.text).toMatch(/^The studio can’t be reached, so that didn’t change/));
  expect(images.getByRole<HTMLInputElement>("radio", { name: "Four at a time" }).checked).toBe(true);
});

it("leads back to the first steps while they aren't finished", async () => {
  studio.set({ onboarding: { version: 1, status: "open", at: "writer", projectId: newId(), passed: [] } });
  await show();
  expect(await screen.findByRole("button", { name: /Continue setup/ })).toBeTruthy();
});

it("reads a model's name, and a limit that is over is no limit", () => {
  const window = (minutes: number | null) => ({ usedPercent: 10, resetsAt: null, minutes });
  expect(weekOf({ windows: [window(300), window(10_080)], drawUntil: 80 })?.left).toBe(90);
  expect(weekOf({ windows: [window(300)], drawUntil: 80 }), "a few hours are no week").toBeUndefined();
  expect(["claude-opus-5-5", "gpt-6.2-astra", "gemini-4-neon", "odd"].map(versionOf)).toEqual(["Opus 5.5", "6.2 Astra", "4 Neon", "odd"]);
  const limit: ModelStanding = { vendor: "openai", model: "gpt-6.2-astra", state: "limit", until: "2026-12-24T03:00:00Z" };
  expect(standingOf(limit, new Date("2026-12-23T03:00:00Z"))).toMatchObject({ isAble: false, words: expect.stringMatching(/^Used up until \w+day/) as string });
  expect(standingOf(limit, new Date("2026-12-24T03:00:01Z"))).toMatchObject({ isAble: true });
});

it("saves the diagnostics under their own name, and only for the director", async () => {
  await show();
  await go("App");
  await userEvent.click(row("Report a problem"));
  const saved: { name: string; href: string }[] = [];
  vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(function (this: HTMLAnchorElement) {
    saved.push({ name: this.download, href: this.href });
  });
  const blobs: Blob[] = [];
  vi.stubGlobal("URL", Object.assign(URL, { createObjectURL: (blob: Blob) => `blob:${blobs.push(blob)}`, revokeObjectURL: () => undefined }));
  const answers = [
    new Response("broken", { status: 500 }),
    new Response("PK", { headers: { "Content-Type": "application/zip", "Content-Disposition": 'attachment; filename="alm-diagnostics-20261224-183000.zip"' } }),
  ];
  const asked = vi.fn(async () => answers.shift() ?? Response.error());
  vi.stubGlobal("fetch", asked);

  const button = screen.getByRole("button", { name: "Export diagnostics…" });
  expect(button.dataset).toMatchObject({ final: "", agentConfirm: expect.stringContaining("bug report") });
  await userEvent.click(button);
  expect(await screen.findByRole("alert")).toHaveProperty("textContent", expect.stringContaining("Help menu"));
  expect(saved).toEqual([]);
  await userEvent.click(button);
  await waitFor(() => expect(saved).toEqual([{ name: "alm-diagnostics-20261224-183000.zip", href: "blob:1" }]));
  expect(await blobs[0]?.text()).toBe("PK");
  expect(asked).toHaveBeenLastCalledWith("/api/diagnostics", { method: "POST", headers: { "X-ALM": "1" } });
});
