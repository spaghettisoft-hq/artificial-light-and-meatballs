// @vitest-environment node
import { describe, expect, it } from "vitest";
import { catalog, genuiPrompt, safeSpec } from "./catalog";

const spec = (type: string, props: unknown) => ({ root: "a", elements: { a: { type, props, children: [] } } });
const VALID: [string, Record<string, unknown>][] = [
  ["TakeComparison", { shotId: "s", takeIds: ["t1", "t2"], caption: "Which one?" }],
  ["CostQuote", { quoteId: "q" }],
  ["PitchDiff", { before: "Old", after: "New", sceneId: "s1", title: "The door", summary: "Shorter" }],
  ["CharacterCard", { castId: "c", note: "She is in it" }],
  ["ConnectProvider", { providerId: "fal", reason: "For clips" }],
];

describe("the catalog", () => {
  it.each(VALID)("takes a %s", (type, props) => {
    expect(catalog.validate(spec(type, props)).success).toBe(true);
    expect(safeSpec(spec(type, props))?.elements.card).toEqual({ type, props, children: [] });
  });

  it.each<[string, string, unknown]>([
    ["an unknown card", "Iframe", { src: "https://example.com" }],
    ["a name every object has", "constructor", {}],
    ["a missing id", "CostQuote", { summary: "Cheap" }],
    ["an empty id", "CostQuote", { quoteId: "" }],
    ["an id that is a number", "CharacterCard", { castId: 4 }],
    ["takes that are no list", "TakeComparison", { shotId: "s", takeIds: "t1" }],
    ["no takes", "TakeComparison", { shotId: "s", takeIds: [] }],
    ["no props", "PitchDiff", undefined],
  ])("refuses %s", (_, type, props) => {
    expect(catalog.validate(spec(type, props)).success).toBe(false);
    expect(safeSpec(spec(type, props))).toBeUndefined();
  });

  it("leaves behind a price, an action, state and anything else that isn't in it", () => {
    const element = { type: "CostQuote", props: { quoteId: "q", price: 100, provider: "Nobody" }, children: ["b"], on: { press: { action: "approve" } }, visible: { $state: "/x" }, repeat: { statePath: "/x" } };
    const safe = safeSpec({ root: "a", state: { x: [1] }, elements: { a: element, b: element } });
    expect(safe).toEqual({ root: "card", elements: { card: { type: "CostQuote", props: { quoteId: "q" }, children: [] } } });
    // A value that would be looked up while it is drawn is no text.
    expect(safeSpec(spec("CostQuote", { quoteId: "q", summary: { $state: "/x" } }))).toBeUndefined();
  });

  it.each<[string, Record<string, unknown>]>([
    ["nothing", {}],
    ["no elements", { root: "a" }],
    ["elements that are null", { root: "a", elements: null }],
    ["a root that isn't there", { root: "b", elements: {} }],
    ["an element that is a word", { root: "a", elements: { a: "CostQuote" } }],
  ])("shows no card for %s", (_, broken) => expect(safeSpec(broken)).toBeUndefined());

  it("has a JSON schema, and json-render can read the props of every card", () => {
    expect(catalog.jsonSchema()).toMatchObject({ properties: { elements: { additionalProperties: { properties: { type: { enum: VALID.map(([name]) => name) } } } } } });
    const prompt = catalog.prompt();
    for (const name of ["shotId", "quoteId", "before", "after", "castId", "providerId"]) expect(prompt).toContain(`${name}: string`);
  });

  it("is explained in few words", () => {
    const prompt = genuiPrompt();
    expect(prompt.length).toBeLessThan(2_600);
    for (const [name] of VALID) expect(prompt).toContain(`- ${name} {`);
    expect(prompt).toContain("- TakeComparison { shotId: string, takeIds: string[], caption?: string }");
    expect(prompt.length).toBeLessThan(catalog.prompt().length / 4);
  });
});
