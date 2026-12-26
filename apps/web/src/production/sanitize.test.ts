import { describe, expect, it } from "vitest";
import { isFiltered, sanitizePrompt } from "./sanitize";

const sent = (words: string, provider = "higgsfield"): string => sanitizePrompt(words, provider).prompt;

describe("the words that go to a provider with a filter", () => {
  it.each([
    ["In the style of Pixar, a pot stands on a stove.", "In the style of stylized feature-film 3D animation, a pot stands on a stove."],
    ["Pixar-style 3D animation. A pot.", "Stylized feature-film 3D animation. A pot."],
    ["It looks like a Disney/Pixar's film", "It looks like a stylized feature-film 3D animation film"],
    ["Like Walt Disney, and like DreamWorks.", "Like classic feature-film animation, and like stylized feature-film 3D animation."],
    ["a Studio Ghibli kitchen", "a hand-painted feature-film 2D animation kitchen"],
  ])("name no studio: %s", (words, clean) => expect(sent(words)).toBe(clean));

  it.each([
    ["An 8-year-old girl laughs.", "A young girl laughs."],
    ["a 17 year old student, 16yo", "a young student, young"],
    ["The 8-year-old laughs.", "The young person laughs."],
    ["Tim is eight years old. Mo, aged 9, runs.", "Tim is young. Mo, young, runs."],
    ["A seven-year-old blonde boy and two 5 year olds", "A young blonde boy and two young children"],
  ])("say no child's age: %s", (words, clean) => expect(sent(words)).toBe(clean));

  it.each([
    ["The lid blasts off the pot. Glass shattering.", "The lid launches magically upward off the pot. Glass coming gently apart."],
    ["The meatball blasts through the roof", "The meatball launches magically upward through the roof"],
    ["The sauce explodes! An explosion of flavor, then a blast of steam.", "The sauce pops open softly! A soft burst of flavor, then a puff of steam."],
    ["a big blast", "a big puff of air"],
  ])("only sound calm: %s", (words, clean) => expect(sent(words)).toBe(clean));

  it.each(["a 42-year-old man with a 12-year-old whisky", "The marvel of warm illumination on page 12", "She is 18 years old.", "A photo shoot at the age of steam"])("leave alone what is fine: %s", (words) => {
    expect(sanitizePrompt(words, "higgsfield")).toEqual({ prompt: words, changes: [] });
  });

  it("keep every line that is said, word for word, because it is heard that way", () => {
    const line = "Karen, off camera, says: “My Pixar lamp explodes, and I am 8 years old!”";
    expect(sent(`The pot explodes. ${line} It shatters.`)).toBe(`The pot pops open softly. ${line} It comes gently apart.`);
  });

  it("come out the same each time, and once more changes nothing", () => {
    const words = "Pixar look. An 8-year-old girl. The pot explodes, shatters and blasts off. An explosive explosion.\n\nAvoid this: Disney eyes.";
    const once = sent(words);
    expect(once).not.toMatch(/pixar|disney|8|explo|shatter|blast/i);
    expect([sent(words), sent(once)]).toEqual([once, once]);
    expect(once.split("\n")).toHaveLength(3);
  });

  it("are the director's own again for whoever works on this computer, and never for somebody nobody knows", () => {
    expect(sent("Pixar", "ollama")).toBe("Pixar");
    expect(["higgsfield", "fal", "kie", "somebody new", "ollama"].map(isFiltered)).toEqual([true, true, true, true, false]);
  });

  it("say what was put another way, once for each", () => {
    expect(sanitizePrompt("Pixar pots. It explodes, and explodes.", "fal").changes).toEqual([{ from: "Pixar", to: "Stylized feature-film 3D animation" }, { from: "explodes", to: "pops open softly" }]);
  });
});
