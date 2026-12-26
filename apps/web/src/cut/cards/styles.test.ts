// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { DataOf } from "../../protocol";
import { bannedIn, type CardSection, dress, isWearing, stylesOf, wordsOf } from "./styles";

const kit: DataOf<"brand"> = {
  name: "Al Dente", version: 1, logoAssetIds: ["master", "reversed", "noodle"], voice: "", claims: [], bannedWords: ["artisanal", "journey"], sonicAssetIds: [],
  colors: [{ name: "Sauce", hex: "#7a2217" }, { name: "Pomodoro", hex: "#c0422c" }, { name: "Flour", hex: "#fbf6ea" }],
  fonts: ["Sugo Display", "Bebas Neue"], endCards: [{ text: "It’s ready when it’s ready." }, { assetId: "end" }],
};
const card = (over: Partial<CardSection> = {}): CardSection => ({ id: "c", type: "card", template: "title", text: { title: "Say it once", subtitle: "Then eat" }, frames: 48, ...over });
const style = (name: string) => {
  const found = stylesOf(kit).find((each) => each.name === name);
  if (!found) throw new Error(`No ${name}.`);
  return found;
};

describe("card styles", () => {
  it("come from the kit: its colors, its marks, its end cards, and a face the renderer has", () => {
    expect(stylesOf(kit).map(({ name }) => name)).toEqual(["Plain", "Sauce", "Flour", "Pomodoro", "Logo", "Logo, reversed", "End card", "End card"]);
    expect(style("Sauce").look).toEqual({ ground: "#7A2217", ink: "#FBF6EA", accent: "#C0422C", face: "Bebas Neue" });
    expect(style("Flour").look.ink).toBe("#7A2217");
    expect(stylesOf(undefined).map(({ name }) => name)).toEqual(["Plain", "Presents"]);
  });

  it("change how a card looks and keep his words", () => {
    const logo = dress(card(), style("Logo"));
    expect(logo).toMatchObject({ template: "mark", logoAssetId: "master", text: { title: "Say it once", subtitle: "Then eat" } });
    expect(isWearing(logo, style("Logo"))).toBe(true);
    const plain = dress(logo, style("Plain"));
    expect(plain).toEqual(card());
    expect(wordsOf(dress(card(), style("End card")))).toEqual(["Say it once", "Then eat"]);
  });

  it("keep words that a style has no line for, and give them back", () => {
    const full = card({ text: { title: "Say it once", subtitle: "Then eat", kicker: "Tonight" } });
    const presents = stylesOf(undefined).find(({ id }) => id === "presents");
    if (!presents) throw new Error("No Presents.");
    const short = dress(full, presents);
    expect(wordsOf(short)).toEqual(["Say it once"]);
    expect(dress(dress(short, style("Logo")), style("Plain"))).toEqual(full);
    expect(bannedIn(wordsOf(short), ["tonight"])).toEqual([]);
  });

  it("brings an end card's own words only to an empty card", () => {
    expect(dress(card({ text: { title: "" } }), style("End card")).text.title).toBe("It’s ready when it’s ready.");
  });

  it("points out whole words the brand doesn't use", () => {
    expect(bannedIn(["An Artisanal, slow", "journey"], kit.bannedWords)).toEqual(["artisanal", "journey"]);
    expect(bannedIn(["Journeyman", "partisanal"], kit.bannedWords)).toEqual([]);
  });
});
