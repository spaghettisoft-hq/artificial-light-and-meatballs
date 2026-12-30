import { describe, expect, it } from "vitest";
import { PROVIDERS } from "../protocol/providers";
import type { ModelStanding } from "../protocol/settings";
import { actingEditorOf, DEFAULTS, drawerOf, EVERYTHING, FILTERS, ITEMS, type Now, search, seatsOf, shownItems } from "./catalog";
import { costWords, nameOf, stateOf } from "./who";

const model = (vendor: string, name: string, state: ModelStanding["state"] = "ready"): ModelStanding => ({ vendor, model: name, state, until: null });
const nowWith = (more: Partial<Now> = {}, models: ModelStanding[] = []): Now => ({
  settings: DEFAULTS,
  heard: { connections: { secrets: { storage: "keychain", connected: {} }, caps: [], trouble: null }, models },
  allowances: {},
  tools: null,
  theme: "studio-dark",
  isSpliceyOn: true,
  hasKeys: true,
  ...more,
});
const names = (now: Now, query: string) => search(shownItems(now), query, now).map(({ id }) => id);
const item = (id: string) => ITEMS.find((one) => one.id === id) ?? expect.fail(`No ${id}.`);

describe("search", () => {
  it("goes by plain words, in any case, and every word has to be there", () => {
    const now = nowWith();
    expect(names(now, "Pictures")).toEqual(["images", "codex", "google"]);
    expect(names(now, "talk key")).toEqual(["talk"]);
    expect(names(now, "theme")).toEqual(["look"]);
    expect(names(now, "private")).toEqual(["ollama", "lmstudio"]);
    expect(names(now, "video credits")).toEqual(["video"]);
    expect(names(now, "nothing like this")).toEqual([]);
    expect(names(now, "   ")).toEqual([]);
  });

  it("has no talk key on a device without keys", () => {
    expect(names(nowWith({ hasKeys: false }), "talk key")).toEqual([]);
  });

  it("calls ChatGPT ChatGPT, and finds it by its program too", () => {
    expect(nameOf("codex")).toBe("ChatGPT");
    expect(names(nowWith(), "codex")).toEqual(["codex"]);
  });
});

describe("what each choice means", () => {
  it("leaves a writer who never connected out of the seats, and the setting as it is", () => {
    const now = nowWith({}, [model("openai", "gpt-6.2-astra")]);
    expect(seatsOf(now)).toEqual(["openai"]);
    expect(now.settings.writers).toEqual(["anthropic", "openai", "google"]);
    // The editor that is chosen can't, so the next writer edits.
    expect(actingEditorOf(now)).toBe("openai");
    expect(drawerOf(now)).toBe("codex");
    expect(item("writers").trouble(now)).toBeUndefined();
    expect(item("writers").trouble(nowWith())).toBe("Add a writer");
  });

  it("says when somebody who was connected can't work", () => {
    const now = nowWith({}, [model("openai", "gpt-6.2-astra", "limit")]);
    expect(seatsOf(now)).toEqual(["openai"]);
    expect(item("writers").trouble(now)).toBe("ChatGPT: used up for now");
  });

  it("has images wait once the week is down to where they stop", () => {
    const allowances = { codex: { windows: [{ usedPercent: 85, resetsAt: "2026-12-28T15:00:00Z", minutes: 10_080 }], drawUntil: 80 } };
    const now = nowWith({ allowances }, [model("openai", "gpt-6.2-astra")]);
    expect(item("images").trouble(now)).toMatch(/^Images paused until \w+day/);
    expect(item("images").trouble(nowWith({ allowances: { codex: { ...allowances.codex, windows: [{ usedPercent: 10, resetsAt: null, minutes: 10_080 }] } } }, [model("openai", "gpt-6.2-astra")]))).toBeUndefined();
  });

  it("needs a key and a cap before somebody paid by use can work", () => {
    const openai = PROVIDERS.get("openai") ?? expect.fail();
    const heard = (connected: boolean, cap: number | null) => ({ connections: { secrets: { storage: "keychain" as const, connected: { openai: connected } }, caps: [{ provider: "openai", unit: "usd" as const, month: "2026-12", capHundredths: cap, spentHundredths: 0, reservedHundredths: 0, remainingHundredths: cap ?? 0 }], trouble: null }, models: [] });
    expect(stateOf(openai, heard(false, null))).toMatchObject({ words: "No API key", isAble: false, wasConnected: false });
    expect(stateOf(openai, heard(true, null))).toMatchObject({ words: "Needs a monthly cap", isAble: false, wasConnected: true });
    expect(stateOf(openai, heard(true, 2000))).toMatchObject({ words: "Connected", isAble: true });
    expect(costWords(openai)).toBe("$8.00 in, $40.00 out per million tokens");
  });

  it("files each setting under the filters it belongs to", () => {
    const now = nowWith();
    const under = (id: string) => EVERYTHING.filter((one) => FILTERS.find((each) => each.id === id)?.has(one, now)).map(({ id: which }) => which);
    expect(under("device")).toEqual(["splicey", "look"]);
    expect(under("changed")).toEqual([]);
    expect(under("money")).toEqual(["writers", "editor", "video", "openai", "anthropic", "gemini-api", "openrouter", "xai", "higgsfield", "fal", "kie", "elevenlabs"]);
    // Nobody is connected, so only Splicey sends anything.
    expect(under("online")).toEqual(["splicey"]);
    expect(under("changed").length).toBe(0);
    const changed = nowWith({ settings: { ...DEFAULTS, talkKey: "ctrl" }, theme: "obsidian-silver", isSpliceyOn: false });
    expect(EVERYTHING.filter((one) => one.isChanged(changed)).map(({ id }) => id)).toEqual(["talk", "splicey", "look"]);
  });
});
