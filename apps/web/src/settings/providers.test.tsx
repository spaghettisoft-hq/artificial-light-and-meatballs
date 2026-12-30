import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeAll, beforeEach, describe, expect, it, vi } from "vitest";
import registry from "../../../../providers/registry.json";
import { newId } from "../protocol";
import type { ModelStanding } from "../protocol/settings";
import type { Ask, AskAnswer } from "../protocol/splicey";
import { executeUiAction, startUiAgent } from "../splicey/agent";
import { controlsNow } from "../splicey/controls";
import { Hands } from "../splicey/hands";
import { lookAround } from "../splicey/map";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import { hundredthsIn, monthLine } from "./connections";
import Settings from "./Settings";
import { forget } from "./undo";
import "./popovers.test-support";
import { nameOf } from "./who";

const KEY = "sk-made-up-0123456789";
let studio: FakeStudio;
let store: Store;

// What main.tsx does, before anything renders.
beforeAll(startUiAgent);
beforeEach(async () => {
  localStorage.clear();
  forget();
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
  await userEvent.click(within(screen.getByRole("navigation", { name: "Settings" })).getByRole("button", { name: /^Accounts/ }));
}
const model = (vendor: string, name: string, state: ModelStanding["state"] = "ready"): ModelStanding => ({ vendor, model: name, state, until: null });
// By its label, which is cheaper to look for than its role on a page this full.
const tile = (name: string) => screen.getByLabelText<HTMLButtonElement>(new RegExp(`^${name.replace(".", "\\.")}: `), { selector: "button" });
/** Opens the sheet of one account, if it isn't open yet. */
const sheet = async (name: string) => {
  if (tile(name).getAttribute("aria-expanded") !== "true") await userEvent.click(tile(name));
  return within(screen.getByLabelText(name, { selector: "section" }));
};
const job = async (name: string, what: string) => (await sheet(name)).getByRole("button", { name: new RegExp(what) });
const connect = async (name: string) => {
  const here = await sheet(name);
  await userEvent.type(here.getByLabelText(`API key for ${name}`), KEY);
  await userEvent.click(here.getByRole("button", { name: `Connect ${name}` }));
  await waitFor(() => expect(tile(name).textContent).not.toContain("No API key"));
};

it("shows everybody in the registry, with what each needs", async () => {
  await open();
  for (const { id, auth, billing } of registry.providers) {
    const name = nameOf(id);
    const here = await sheet(name);
    expect(here.getAllByRole<HTMLAnchorElement>("link").map(({ href }) => href.replace(/\/$/, "")), id).toContain(auth.helpUrl.replace(/\/$/, ""));
    expect(here.queryByLabelText(`API key for ${name}`) !== null, id).toBe(auth.kind === "apiKey");
    expect(here.queryByLabelText(`Monthly cap for ${name}`) !== null, id).toBe(billing.kind === "metered");
  }
  expect((await sheet("Ollama")).getByText(/127\.0\.0\.1:11434, so a Private film can use it/)).toBeTruthy();
  expect(tile("Ollama").textContent).toContain("Not running");
  expect((await sheet("OpenAI API")).getByText("$8.00 in, $40.00 out per million tokens")).toBeTruthy();
  expect((await sheet("fal.ai")).getByText(/^Priced per request, in dollars/)).toBeTruthy();
});

it("says how each one stands that needs no key here", async () => {
  studio.set({}, { models: [model("anthropic", "claude-opus-5-5"), model("openai", "gpt-6.2-astra", "signIn"), model("ollama", "llama5:8b"), model("lmstudio", "", "signIn"), model("higgsfield", "")] });
  await open();
  await waitFor(() => expect(tile("Claude").textContent).toContain("Connected"));
  expect(tile("ChatGPT").textContent).toContain("Not signed in");
  expect(tile("Ollama").textContent).toContain("Running");
  expect(tile("LM Studio").textContent).toContain("No model yet");
  expect(tile("Higgsfield").textContent).toContain("Connected");
  expect((await sheet("Claude")).getByText("Opus 5.5")).toBeTruthy();
  expect((await sheet("Higgsfield")).getByText(/higgsfield auth login/)).toBeTruthy();
  // Connected first.
  expect([...document.querySelectorAll(".account-tile")].slice(0, 3).map((each) => each.querySelector("strong")?.textContent)).toEqual(["Claude", "Ollama", "LM Studio"]);
});

it("sorts and narrows, in a sentence", async () => {
  await open();
  await userEvent.click(screen.getByRole("button", { name: "Task: any task" }));
  await userEvent.click(await screen.findByRole("menuitemradio", { name: "video" }));
  await waitFor(() => expect([...document.querySelectorAll(".account-tile")].map((each) => each.querySelector("strong")?.textContent)).toEqual(["Higgsfield", "fal.ai", "Kie AI"]));
});

describe("an API key", () => {
  it("goes in, is gone from the page at once, and never comes back", async () => {
    await open();
    const field = (await sheet("OpenAI API")).getByLabelText<HTMLInputElement>("API key for OpenAI API");
    expect(field.type).toBe("password");
    await connect("OpenAI API");
    expect(studio.keys.get("openai")).toBe(KEY);
    expect(field.value).toBe("");
    expect(document.documentElement.outerHTML).not.toContain(KEY);
    expect(JSON.stringify([store.providers.now, { ...localStorage }])).not.toContain(KEY);

    await userEvent.type(field, "sk-another");
    await userEvent.click((await sheet("OpenAI API")).getByRole("button", { name: "Replace OpenAI API" }));
    await waitFor(() => expect(studio.keys.get("openai")).toBe("sk-another"));
    await userEvent.click((await sheet("OpenAI API")).getByRole("button", { name: "Remove the key for OpenAI API" }));
    await waitFor(() => expect(tile("OpenAI API").textContent).toContain("No API key"));
    expect(studio.keys.size).toBe(0);
  });

  it("is gone from the field also when it doesn't arrive, and an empty one goes nowhere", async () => {
    await open();
    await userEvent.click((await sheet("Grok")).getByRole("button", { name: "Connect Grok" }));
    expect(studio.requests.some((each) => each.startsWith("PUT"))).toBe(false);
    studio.isDown = true;
    const field = (await sheet("Grok")).getByLabelText<HTMLInputElement>("API key for Grok");
    await userEvent.type(field, `${KEY}{Enter}`);
    await waitFor(() => expect(store.notice?.text).toMatch(/can’t be reached/));
    expect(field.value).toBe("");
    expect(tile("Grok").textContent).toContain("No API key");
  });

  it.each([["keychain", "Stored in your system keychain."], ["file", "Stored in a file only your account can read."]] as const)("says where it is, in the %s", async (storage, words) => {
    studio.storage = storage;
    await open();
    expect((await sheet("Grok")).getByText(new RegExp(words.replace(".", "\\.")))).toBeTruthy();
  });
});

describe("somebody who costs money with every use", () => {
  it("can write only once there is a key and a cap, and stays chosen without one", async () => {
    studio.set({ writers: ["anthropic"] }, { models: [model("anthropic", "claude-opus-5-5")] });
    await open();
    expect(await job("OpenAI API", "Writer")).toHaveProperty("disabled", true);
    await connect("OpenAI API");
    expect(tile("OpenAI API").textContent).toContain("Needs a monthly cap");
    expect(await job("OpenAI API", "Writer")).toHaveProperty("disabled", true);
    expect(await job("OpenAI API", "Editor")).toHaveProperty("disabled", true);

    const cap = async () => (await sheet("OpenAI API")).getByLabelText<HTMLInputElement>("Monthly cap for OpenAI API");
    await userEvent.type(await cap(), "a lot{Enter}");
    expect(store.notice?.text).toBe("Type the cap as an amount, such as 20.");
    await userEvent.clear(await cap());
    await userEvent.type(await cap(), "20{Enter}");
    await waitFor(async () => expect(await job("OpenAI API", "Writer")).toHaveProperty("disabled", false));
    expect((await cap()).value).toBe("20.00");
    expect((await sheet("OpenAI API")).getByText("$20.00/month")).toBeTruthy();
    await userEvent.click(await job("OpenAI API", "Writer"));
    await waitFor(() => expect(studio.settings.settings.writers).toEqual(["anthropic", "openai-api"]));

    // Without its cap it stays where it is, says why it can't, and can be taken out.
    await userEvent.click((await sheet("OpenAI API")).getByRole("button", { name: "Remove the cap for OpenAI API" }));
    await waitFor(() => expect(tile("OpenAI API").textContent).toContain("Needs a monthly cap"));
    expect(await job("OpenAI API", "Writer")).toMatchObject({ disabled: false, ariaPressed: "true" });
    await userEvent.click(await job("OpenAI API", "Writer"));
    await waitFor(() => expect(studio.settings.settings.writers).toEqual(["anthropic"]));
  });

  it("shows what is spent, set aside and left, in what it counts in", async () => {
    studio.keys.set("xai", KEY);
    await open();
    act(() => void studio.setCap("xai", 2000, { spentHundredths: 123, reservedHundredths: 40 }));
    await waitFor(async () => expect((await sheet("Grok")).getByText(/\$1\.23 spent and \$0\.40 set aside\. \$18\.37 of \$20\.00 is left this month\./)).toBeTruthy());
    act(() => void studio.setCap("xai", 100));
    await waitFor(() => expect(tile("Grok").textContent).toContain("This month’s cap is used up"));
  });

  it("reads an amount as somebody types it, and nothing else", () => {
    expect(["20", "$20", " 1,234.50 ", "0", "0.5", "19.99"].map(hundredthsIn)).toEqual([2000, 2000, 123_450, 0, 50, 1999]);
    for (const wrong of ["", "a lot", "-5", "1e3", "20.005", "99999999"]) expect(hundredthsIn(wrong), wrong).toBeUndefined();
    const cap = { provider: "x", unit: "credits" as const, month: "2026-12", capHundredths: null, spentHundredths: 100, reservedHundredths: 0, remainingHundredths: 0 };
    expect(monthLine(cap)).toBe("1 credit spent this month. Nothing more goes out without a cap.");
  });
});

it("lets three write at most", async () => {
  studio.set({}, { models: [model("anthropic", "claude-opus-5-5"), model("openai", "gpt-6.2-astra"), model("google", "gemini-4-neon"), model("ollama", "llama5:8b")] });
  await open();
  await waitFor(async () => expect(await job("Ollama", "Writer")).toHaveProperty("disabled", true));
  await userEvent.click(await job("Gemini", "Writer"));
  await waitFor(async () => expect(await job("Ollama", "Writer")).toHaveProperty("disabled", false));
  await userEvent.click(await job("Ollama", "Writer"));
  await waitFor(() => expect(studio.settings.settings.writers).toEqual(["anthropic", "openai", "ollama"]));
});

describe("Git Bash", () => {
  const isShown = async (): Promise<boolean> => {
    await open();
    const found = (await sheet("Claude")).queryByText(/needs Git Bash/) !== null;
    expect(screen.queryAllByText(/needs Git Bash/)).toHaveLength(found ? 1 : 0);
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
    expect((await sheet("Claude")).getByRole<HTMLAnchorElement>("link", { name: "Git for Windows" }).href).toBe("https://git-scm.com/downloads/win");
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

it("leaves keys, caps and who does what to the director, whichever way Splicey tries", async () => {
  // There is no layout here, so everything is on the screen.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 50, 50));
  studio.keys.set("openai", KEY);
  studio.setCap("openai", 2000);
  studio.set({ writers: ["anthropic", "google"] }, { models: [model("anthropic", "claude-opus-5-5"), model("google", "gemini-4-neon"), model("ollama", "llama5:8b")] });
  await open();
  const here = await sheet("OpenAI API");
  await waitFor(() => expect(here.getByText("$20.00/month")).toBeTruthy());
  const before = [studio.requests.filter((each) => !each.startsWith("GET")).length, JSON.stringify([studio.caps, studio.settings, [...studio.keys]])];

  const buttons = here.getAllByRole("button").filter((each) => !/^Close|Look again/.test(each.getAttribute("aria-label") ?? each.textContent ?? ""));
  const names = buttons.map((each) => each.getAttribute("aria-label") ?? each.textContent ?? "");
  expect(names).toEqual(expect.arrayContaining(["Replace OpenAI API", "Remove the key for OpenAI API", "Set the cap for OpenAI API", "Remove the cap for OpenAI API", "Writer", "Editor"]));
  // Through the UI SDK, by `snapshot` and `act`.
  const { controls } = controlsNow();
  for (const button of buttons) {
    const name = button.getAttribute("aria-label") ?? button.textContent ?? "";
    expect(button.dataset, name).toMatchObject({ final: "", agentConfirm: expect.any(String) });
    const control = controls.find(({ label }) => label === name);
    if (!control) continue;
    expect(control, name).toMatchObject({ onlyDirector: expect.any(String), actions: [] });
    expect(await executeUiAction({ ref: control.ref, action: "press" }), name).toEqual({ isDone: false, says: `Only the director can do this: ${control.onlyDirector}` });
  }
  const secret = here.getAllByLabelText(/^API key for/);
  const inputs = here.getAllByLabelText<HTMLInputElement>(/^Monthly cap for/);
  for (const input of [...secret, ...inputs]) expect(input.dataset.agentConfirm, input.outerHTML).toBeTruthy();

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
    ...[here.getByRole("button", { name: "Writer" }), here.getByRole("button", { name: "Editor" }), here.getByRole("button", { name: "Remove the cap for OpenAI API" })].map((element): Ask => ({ do: "press", name: nameOf(element) })),
    // Words in a field are no press, and are his to leave alone too.
    { do: "press", name: nameOf(here.getByLabelText("Monthly cap for OpenAI API")), text: "9999" },
  ];
  for (const [index, ask] of asks.entries()) {
    act(() => store.asks.hear({ id: `ask-${index}`, jobId: "job", page: "me", ask }));
    await waitFor(() => expect(answers).toHaveLength(index + 1), { timeout: 5_000 });
    expect(answers[index]).toMatchObject({ isDone: false, says: expect.stringMatching(/^Only the director can/) });
  }
  hands.close();
  expect(here.getByLabelText<HTMLInputElement>("Monthly cap for OpenAI API").value).toBe("20.00");
  expect([studio.requests.filter((each) => !each.startsWith("GET")).length, JSON.stringify([studio.caps, studio.settings, [...studio.keys]])]).toEqual(before);
});
