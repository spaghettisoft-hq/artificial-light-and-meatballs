import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import registry from "../../../../providers/registry.json";
import { newId } from "../protocol";
import type { Ask, AskAnswer } from "../protocol/splicey";
import { executeUiAction, startUiAgent } from "../splicey/agent";
import { controlsNow } from "../splicey/controls";
import { Hands } from "../splicey/hands";
import { lookAround } from "../splicey/map";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import { hundredthsIn, monthLine } from "./connections";
import Settings from "./Settings";

const KEY = "sk-made-up-0123456789";
let studio: FakeStudio;
let store: Store;

// What main.tsx does, before anything renders.
beforeAll(startUiAgent);
beforeEach(async () => {
  localStorage.clear();
  studio = new FakeStudio();
  store = await Store.open({ database: `providers-${newId()}`, api: new Api(studio.fetch) });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  store.close();
});

async function open(): Promise<void> {
  store.start();
  render(
    <StoreProvider store={store}>
      <Settings />
    </StoreProvider>,
  );
  await waitFor(() => expect(store.providers.now.secrets).not.toBeNull());
}
const section = () => within(screen.getByRole("region", { name: "Providers" }));
const row = (name: string) => within(section().getByRole("listitem", { name }));
const writer = (name: string) => within(screen.getByRole("group", { name: "Written by" })).getByRole<HTMLInputElement>("checkbox", { name });
const editor = (name: string) => within(screen.getByRole("radiogroup", { name: "Edited by" })).getByRole<HTMLInputElement>("radio", { name });
const connect = async (name: string) => {
  await userEvent.type(row(name).getByLabelText(`API key for ${name}`), KEY);
  await userEvent.click(row(name).getByRole("button", { name: `Connect ${name}` }));
  await row(name).findByText("Connected");
};

it("shows everybody in the registry, each where they belong", async () => {
  await open();
  const shown = section().getAllByRole("group").map((group) => within(group).getAllByRole("listitem").map((item) => item.querySelector("strong")?.textContent));
  const wanted = ["llm", "media", "voice"].map((category) => registry.providers.filter((one) => one.category === category).map(({ label }) => label));
  expect(shown).toEqual(wanted);
  for (const { label, auth } of registry.providers) {
    expect(row(label).getAllByRole<HTMLAnchorElement>("link").map(({ href }) => href.replace(/\/$/, "")), label).toContain(auth.helpUrl.replace(/\/$/, ""));
    expect(row(label).queryByLabelText(`API key for ${label}`) !== null, label).toBe(auth.kind === "apiKey");
  }
  for (const { label, billing } of registry.providers) expect(row(label).queryByLabelText(`Monthly cap for ${label}`) !== null, label).toBe(billing.kind === "metered");
  expect(row("Ollama").getByText(/127\.0\.0\.1:11434, so a Private film can use it/)).toBeTruthy();
  // Before the director connects somebody online, the page says what goes there.
  for (const { label, locality } of registry.providers) expect(row(label).queryByText(new RegExp(`^Online\\. ${label.replace(".", "\\.")} is sent `)) !== null, label).toBe(locality === "outside");
  expect(row("Ollama").getByText("Not running. Start Ollama and download a model there.")).toBeTruthy();
});

it("says how each one stands that needs no key here", async () => {
  studio.set({}, { models: [
    { vendor: "anthropic", model: "claude-opus-5-5", state: "ready", until: null },
    { vendor: "openai", model: "gpt-6.2-astra", state: "signIn", until: null },
    { vendor: "ollama", model: "llama5:8b", state: "ready", until: null },
    { vendor: "lmstudio", model: "", state: "signIn", until: null },
    { vendor: "higgsfield", model: "", state: "ready", until: null },
  ] });
  await open();
  await waitFor(() => expect(row("Claude").getByText("Ready, Opus 5.5")).toBeTruthy());
  expect(row("Codex").getByText("Not signed in")).toBeTruthy();
  expect(row("Ollama").getByText("Ready, llama5:8b")).toBeTruthy();
  expect(row("LM Studio").getByText("No model yet. Download one in LM Studio.")).toBeTruthy();
  expect(row("Higgsfield").getByText("Signed in")).toBeTruthy();
  expect(row("Higgsfield").getByText(/higgsfield auth login/)).toBeTruthy();
});

describe("an API key", () => {
  it("goes in, is gone from the page at once, and never comes back", async () => {
    await open();
    const field = row("OpenAI API").getByLabelText<HTMLInputElement>("API key for OpenAI API");
    expect(field.type).toBe("password");
    await connect("OpenAI API");
    expect(studio.keys.get("openai")).toBe(KEY);
    expect(field.value).toBe("");
    expect(document.documentElement.outerHTML).not.toContain(KEY);
    expect(JSON.stringify([store.providers.now, { ...localStorage }])).not.toContain(KEY);

    await userEvent.type(field, "sk-another");
    await userEvent.click(row("OpenAI API").getByRole("button", { name: "Replace OpenAI API" }));
    await waitFor(() => expect(studio.keys.get("openai")).toBe("sk-another"));
    await userEvent.click(row("OpenAI API").getByRole("button", { name: "Remove the key for OpenAI API" }));
    await row("OpenAI API").findByText("Not connected");
    expect(studio.keys.size).toBe(0);
  });

  it("is gone from the field also when it doesn't arrive, and an empty one goes nowhere", async () => {
    await open();
    await userEvent.click(row("Grok").getByRole("button", { name: "Connect Grok" }));
    expect(studio.requests.some((each) => each.startsWith("PUT"))).toBe(false);
    studio.isDown = true;
    const field = row("Grok").getByLabelText<HTMLInputElement>("API key for Grok");
    await userEvent.type(field, `${KEY}{Enter}`);
    await waitFor(() => expect(store.notice?.text).toMatch(/can’t be reached/));
    expect(field.value).toBe("");
    expect(row("Grok").getByText("Not connected")).toBeTruthy();
  });

  it.each([["keychain", "Stored in your system keychain."], ["file", "Stored in a file only your account can read."]] as const)("says where it is, in the %s", async (storage, words) => {
    studio.storage = storage;
    await open();
    expect(section().getByText(words)).toBeTruthy();
    expect(section().queryAllByText(/^Stored in/)).toHaveLength(1);
  });
});

describe("somebody who costs money with every use", () => {
  it("can write only once there is a key and a cap", async () => {
    studio.set({ writers: ["anthropic"] });
    await open();
    // It isn't in the credits yet. Its own row says what it takes.
    expect(screen.queryByRole("checkbox", { name: "OpenAI API" })).toBeNull();
    expect(row("OpenAI API").getByText("It can write once it has a key and a monthly cap.")).toBeTruthy();
    await connect("OpenAI API");
    expect(writer("OpenAI API").disabled).toBe(true);
    expect(editor("OpenAI API").disabled).toBe(true);
    expect(writer("OpenAI API").closest("label")?.textContent).toContain("Needs a monthly cap first");

    const cap = () => row("OpenAI API").getByLabelText<HTMLInputElement>("Monthly cap for OpenAI API");
    await userEvent.type(cap(), "a lot{Enter}");
    expect(store.notice?.text).toBe("Type the cap as an amount, such as 20.");
    await userEvent.clear(cap());
    await userEvent.type(cap(), "20{Enter}");
    await waitFor(() => expect(writer("OpenAI API").disabled).toBe(false));
    expect(cap().value).toBe("20.00");
    expect(row("OpenAI API").getByText("$20.00/month")).toBeTruthy();
    await userEvent.click(writer("OpenAI API"));
    await waitFor(() => expect(studio.settings.settings.writers).toEqual(["anthropic", "openai-api"]));

    // Without its cap it stays chosen, says why it can't, and can be taken out.
    await userEvent.click(row("OpenAI API").getByRole("button", { name: "Remove the cap for OpenAI API" }));
    await waitFor(() => expect(writer("OpenAI API").closest("label")?.textContent).toContain("Needs a monthly cap first"));
    expect(writer("OpenAI API")).toMatchObject({ checked: true, disabled: false });
    expect(screen.getByText(/^OpenAI API can’t write right now, so Claude writes without it/)).toBeTruthy();
    await userEvent.click(writer("OpenAI API"));
    await waitFor(() => expect(writer("OpenAI API")).toMatchObject({ checked: false, disabled: true }));
  });

  it("shows what is spent, set aside and left, in what it counts in", async () => {
    studio.keys.set("xai", KEY);
    await open();
    act(() => void studio.setCap("xai", 2000, { spentHundredths: 123, reservedHundredths: 40 }));
    await row("Grok").findByText(/\$1\.23 spent and \$0\.40 set aside\. \$18\.37 of \$20\.00 is left this month\./);
    act(() => void studio.setCap("xai", 100));
    await waitFor(() => expect(writer("Grok").closest("label")?.textContent).toContain("The cap for this month is used up"));
  });

  it("reads an amount as somebody types it, and nothing else", () => {
    expect(["20", "$20", " 1,234.50 ", "0", "0.5", "19.99"].map(hundredthsIn)).toEqual([2000, 2000, 123_450, 0, 50, 1999]);
    for (const wrong of ["", "a lot", "-5", "1e3", "20.005", "99999999"]) expect(hundredthsIn(wrong), wrong).toBeUndefined();
    const cap = { provider: "x", unit: "credits" as const, month: "2026-12", capHundredths: null, spentHundredths: 100, reservedHundredths: 0, remainingHundredths: 0 };
    expect(monthLine(cap)).toBe("1 credit spent this month. Nothing more goes out without a cap.");
  });
});

it("lets three write at most, and says how to change them", async () => {
  studio.set({}, { models: [{ vendor: "ollama", model: "llama5:8b", state: "ready", until: null }] });
  await open();
  expect([writer("Claude").disabled, writer("Ollama").disabled]).toEqual([false, true]);
  expect(screen.getByText(/Three is the most/)).toBeTruthy();
  await userEvent.click(writer("Gemini"));
  await waitFor(() => expect(writer("Ollama").disabled).toBe(false));
  await userEvent.click(writer("Ollama"));
  await waitFor(() => expect(studio.settings.settings.writers).toEqual(["anthropic", "openai", "ollama"]));
});

describe("Git Bash", () => {
  const isShown = async (): Promise<boolean> => {
    await open();
    const found = row("Claude").queryByText(/needs Git Bash/) !== null;
    expect(section().queryAllByText(/needs Git Bash/)).toHaveLength(found ? 1 : 0);
    return found;
  };

  it("is only named on Windows", async () => {
    vi.spyOn(navigator, "platform", "get").mockReturnValue("MacIntel");
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7)");
    expect(await isShown()).toBe(false);
  });

  it("is named to a browser on Windows", async () => {
    vi.spyOn(navigator, "userAgent", "get").mockReturnValue("Mozilla/5.0 (Windows NT 10.0; Win64; x64)");
    expect(await isShown()).toBe(true);
    expect(row("Claude").getByRole<HTMLAnchorElement>("link", { name: "Git for Windows" }).href).toBe("https://git-scm.com/downloads/win");
  });

  it("is named in the app on Windows", async () => {
    document.documentElement.dataset.shell = "windows";
    try {
      expect(await isShown()).toBe(true);
    } finally {
      delete document.documentElement.dataset.shell;
    }
  });
});

it("leaves all of it to the director, whichever way Splicey tries", async () => {
  // There is no layout here, so everything is on the screen.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 50, 50));
  studio.keys.set("openai", KEY);
  studio.setCap("openai", 2000);
  studio.set({ writers: ["anthropic", "google"] }, { models: [{ vendor: "ollama", model: "llama5:8b", state: "ready", until: null }] });
  await open();
  await row("OpenAI API").findByText("$20.00/month");
  const before = [studio.requests.filter((each) => !each.startsWith("GET")).length, JSON.stringify([studio.caps, studio.settings, [...studio.keys]])];

  const buttons = section().getAllByRole("button");
  const names = buttons.map((each) => each.getAttribute("aria-label") ?? "");
  expect(names).toEqual(expect.arrayContaining(["Replace OpenAI API", "Remove the key for OpenAI API", "Set the cap for OpenAI API", "Remove the cap for OpenAI API", "Connect fal.ai", "Connect ElevenLabs"]));
  // Through the UI SDK, by `snapshot` and `act`.
  const { controls } = controlsNow();
  for (const name of names) {
    const control = controls.find(({ label }) => label === name);
    expect(control, name).toMatchObject({ onlyDirector: expect.any(String), actions: [] });
    expect(await executeUiAction({ ref: control?.ref ?? "", action: "press" }), name).toEqual({ isDone: false, says: `Only the director can do this: ${control?.onlyDirector}` });
  }
  const secret = section().getAllByLabelText(/^API key for/);
  const inputs = [...section().getAllByLabelText<HTMLInputElement>(/^Monthly cap for/), writer("Claude"), writer("OpenAI API"), writer("Ollama"), editor("OpenAI API"), editor("Ollama")];
  for (const input of [...secret, ...inputs]) {
    expect(input.dataset.agentConfirm, input.outerHTML).toBeTruthy();
    expect(controls.some(({ label, actions }) => label === input.getAttribute("aria-label") && actions.length > 0)).toBe(false);
  }

  // By the map of the screen, where a password field isn't even named.
  const seen = [...lookAround(store).seen.values()];
  expect(seen.some(({ element }) => element !== undefined && secret.includes(element))).toBe(false);
  const nameOf = (element: Element) => seen.find((each) => each.element === element)?.thing.name ?? "";
  for (const element of [...buttons, ...inputs]) expect(seen.find((each) => each.element === element)?.thing, element.outerHTML).toMatchObject({ isFinal: true });
  const answers: AskAnswer[] = [];
  vi.spyOn(store.api, "takeAsk").mockResolvedValue();
  vi.spyOn(store.api, "answerAsk").mockImplementation(async (_, { answer }) => void answers.push(answer));
  const hands = new Hands(store, { page: "me", told: () => ({ words: "Yes, do it.", known: { map: undefined, replies: [] } }), point: () => undefined, did: () => undefined });
  const asks: Ask[] = [
    ...[writer("OpenAI API"), editor("Ollama"), row("OpenAI API").getByRole("button", { name: "Remove the cap for OpenAI API" })].map((element): Ask => ({ do: "press", name: nameOf(element) })),
    // Words in a field are no press, and are his to leave alone too.
    { do: "press", name: nameOf(row("OpenAI API").getByLabelText("Monthly cap for OpenAI API")), text: "9999" },
  ];
  for (const [index, ask] of asks.entries()) {
    act(() => store.asks.hear({ id: `ask-${index}`, jobId: "job", page: "me", ask }));
    await waitFor(() => expect(answers).toHaveLength(index + 1), { timeout: 5_000 });
    expect(answers[index]).toMatchObject({ isDone: false, says: expect.stringMatching(/^Only the director can/) });
  }
  hands.close();
  expect(row("OpenAI API").getByLabelText<HTMLInputElement>("Monthly cap for OpenAI API").value).toBe("20.00");
  expect([studio.requests.filter((each) => !each.startsWith("GET")).length, JSON.stringify([studio.caps, studio.settings, [...studio.keys]])]).toEqual(before);
});
