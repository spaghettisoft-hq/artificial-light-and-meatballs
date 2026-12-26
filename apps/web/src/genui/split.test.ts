// @vitest-environment node
import { createMixedStreamParser } from "@json-render/core";
import { describe, expect, it } from "vitest";
import { mayPress } from "../splicey/price";
import { genuiPrompt, safeSpec } from "./catalog";
import { splitReply, wordsOf } from "./split";

const line = (path: string, value: unknown, op = "add") => JSON.stringify({ op, path, value });
const card = (key: string, type: string, props: object) => `${line("/root", key)}\n${line(`/elements/${key}`, { type, props, children: [] })}`;
const QUOTE = card("a", "CostQuote", { quoteId: "q", summary: "31 credits" });
const MIXED = `Here is the price.\n${QUOTE}\nSay yes when you like it.`;
const shapeOf = (reply: string, isOver?: boolean) => splitReply(reply, isOver).map((part) => (part.is === "words" ? part.text : (safeSpec(part.spec)?.elements.card?.props ?? "no card")));

describe("a reply with cards", () => {
  it("is words and cards, in the order he said them", () => {
    expect(shapeOf(MIXED)).toEqual(["Here is the price.", { quoteId: "q", summary: "31 credits" }, "Say yes when you like it."]);
    expect(shapeOf(`${card("a", "CharacterCard", { castId: "one" })}\nor\n${card("a", "CharacterCard", { castId: "two" })}`)).toEqual([{ castId: "one" }, "or", { castId: "two" }]);
    expect(shapeOf(`${card("a", "CharacterCard", { castId: "one" })}\n${card("b", "CharacterCard", { castId: "two" })}`)).toEqual([{ castId: "one" }, { castId: "two" }]);
  });

  it("never shows a half of one, wherever the stream stops", () => {
    const fenced = ["spec", "json", "jsonl"].map((kind) => MIXED.replace("\n{", `\n\`\`\`${kind}\n{`).replace("}\nSay", "}\n```\nSay"));
    for (const reply of [MIXED, ...fenced]) {
      for (let end = 0; end <= reply.length; end += 1) {
        const parts = splitReply(reply.slice(0, end), false);
        const words = parts.flatMap((part) => (part.is === "words" ? [part.text] : [])).join(" ");
        expect(words).not.toMatch(/[{}`"]|31 credits/);
        expect("Here is the price. Say yes when you like it.".startsWith(words.trim())).toBe(true);
      }
      expect(shapeOf(reply, false)).toEqual(shapeOf(MIXED));
    }
  });

  it.each(["spec", "json", "jsonl"])("hides a %s code block from its first letters on, before any card is in it", (kind) => {
    const opening = `Look.\n\`\`\`${kind}\n`;
    for (let end = "Look.\n`".length; end <= opening.length; end += 1) expect(splitReply(opening.slice(0, end), false)).toEqual([{ is: "words", text: "Look." }]);
  });

  it("is the same whatever pieces json-render gets it in", () => {
    for (const size of [1, 2, 7, 40]) {
      let [words, patches] = ["", 0];
      const parser = createMixedStreamParser({ onText: (text) => (words += text), onPatch: () => (patches += 1) });
      for (let at = 0; at < MIXED.length; at += size) parser.push(MIXED.slice(at, at + size));
      parser.flush();
      expect([words, patches]).toEqual(["Here is the price.\nSay yes when you like it.", 2]);
    }
  });

  it.each(["", "Two seconds shorter.", "  Kept as it is.\n\n- one\n- two\n", "Say {sigh} and `cut`.", "{laughs} That one.", "```\ncode\n```", "```jsonc\n[1]\n```"])("leaves plain words alone: %j", (reply) => {
    expect(splitReply(reply)).toEqual([{ is: "words", text: reply }]);
    expect(wordsOf(reply)).toBe(reply);
  });

  it("drops lines that are broken, and keeps the words and the card around them", () => {
    const broken = ['{"op":"add","path":"/root","val', '{"op":"add","path":7,"value":"31 credits"}', '{"op":"test","path":"/root","value":"31 credits"}', '{"nothing":"31 credits"}', '{"op":"add","path":"/__proto__/hurt","value":true}', "{"];
    expect(shapeOf(["Before.", ...broken, QUOTE, ...broken.slice(0, 3), "After."].join("\n"))).toEqual(["Before.", { quoteId: "q", summary: "31 credits" }, "After."]);
    expect(Reflect.get({}, "hurt")).toBeUndefined();
    expect(shapeOf(`${line("/elements", null)}\n${line("/root", 4)}\nAfter.`)).toEqual(["no card", "After."]);
  });

  it("keeps the words after a code block that is never closed", () => {
    expect(shapeOf(`Look.\n\`\`\`json\n${QUOTE}\nThat is all.`)).toEqual(["Look.", { quoteId: "q", summary: "31 credits" }, "That is all."]);
    expect(shapeOf(`Look.\n\`\`\`spec\nThat is all.`)).toEqual(["Look.\nThat is all."]);
  });

  it("understands the example that Splicey is given", () => {
    const example = genuiPrompt().split("\n").filter((each) => each.startsWith("{")).join("\n");
    expect(shapeOf(example)).toEqual([{ castId: "<id>" }]);
  });

  it("tells the director no price, unless he said it in words", () => {
    const button = { name: "shoot", is: "button", press: "Shoots it", centicredits: 3_100, box: [0, 0, 1, 1] as [number, number, number, number] };
    const press = (reply: string) => mayPress(button, true, { centicredits: 3_100 }, { map: undefined, replies: [wordsOf(reply)] }).isFine;
    // With the raw reply the rule would think so.
    expect(mayPress(button, true, { centicredits: 3_100 }, { map: undefined, replies: [MIXED] }).isFine).toBe(true);
    expect(press(MIXED)).toBe(false);
    expect(press(MIXED.slice(0, MIXED.indexOf('31 credits"') + 11))).toBe(false);
    expect(press(`It is 31 credits.\n${QUOTE}`)).toBe(true);
  });
});
