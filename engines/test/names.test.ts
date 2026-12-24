import assert from "node:assert/strict";
import { describe, it } from "node:test";
import { spellNames } from "../voice/names.ts";

const NAMES = ["Whistle-Stop", "ALM", "Stage One", "Coming Soon", "Marigold", "Lanternfish", "Higgsfield", "Marlow", "Odalys", "Brumble", "Tilda", "Scout", "Percy", "Beacon", "Margaret", "Splicey"];

describe("names in what he said", () => {
  it("are spelled the way ALM spells them", () => {
    const heard: [string, string][] = [
      ["This is for whistle-stop, over.", "This is for Whistle-Stop, over."],
      ["a whistle stop one", "a Whistle-Stop one"],
      ["Stage 1, take the day off.", "Stage One, take the day off."],
      ["Something for lantern fish.", "Something for Lanternfish."],
      ["We make it in Hicksfield.", "We make it in Higgsfield."],
      ["Marlowe's fridge, and Marlowe.", "Marlow's fridge, and Marlow."],
      ["And Marlo says no.", "And Marlow says no."],
      ["We open on Odalise at a party.", "We open on Odalys at a party."],
      ["alm, ten slides", "ALM, ten slides"],
      ["Hey Splissy, is this Splicy's jacket?", "Hey Splicey, is this Splicey's jacket?"],
    ];
    for (const [said, wanted] of heard) assert.equal(spellNames(said, NAMES), wanted);
  });

  it("never take the place of another word", () => {
    const same = [
      "Rumble, bumble, crumble and tumble.",
      "He is on stage. One of them leaves.",
      "A marrow, a mallow and a narrow door.",
      "It was paid for, and we put the bacon back on. That patty is a margarita.",
      "Art is hard, and the lantern by the fish is warm.",
      "The film is tilted, and the field is higher.",
      "Two on stage, 11 at work.",
      "Make it spicy, and splice these two.",
      "",
    ];
    for (const said of same) assert.equal(spellNames(said, NAMES), said);
    assert.equal(spellNames("Nobody is called that.", ["", " ", "a"]), "Nobody is called that.");
  });
});
