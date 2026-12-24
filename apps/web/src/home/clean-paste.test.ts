import { describe, expect, it } from "vitest";
import { cleanPaste } from "./clean-paste";

const code = (...codes: number[]) => String.fromCharCode(...codes);
const [NBSP, WORD_BREAK, LINE, PARAGRAPH, NO_WIDTH, SOFT_HYPHEN] = [0xa0, 0x0b, 0x2028, 0x2029, 0x200b, 0xad].map((each) => code(each));

describe("text from a document", () => {
  it("keeps his lines, his speakers and his paragraphs as they are", () => {
    const his = "A host ends an interview.  She turns.\n\nHost: so how does it work\nBruno: there is no feed\npercy: ya we dont do that\n\nCut to the slide.\nno feeds, no likes.\nwhistle stop";
    expect(cleanPaste(his)).toBe(his);
  });

  it("takes away what only the document needed", () => {
    expect(cleanPaste(`Host:${NBSP}hello${WORD_BREAK}Guest: hi  \r\n\r\n\r\n \r\n   The end${NO_WIDTH}.`)).toBe("Host: hello\nGuest: hi\n\nThe end.");
    expect(cleanPaste(`One${LINE}two${PARAGRAPH}three`)).toBe("One\ntwo\n\nthree");
    expect(cleanPaste(`uni${SOFT_HYPHEN}corn`)).toBe("unicorn");
    expect(cleanPaste("Shots:\n•\tA dog\n·  A cat")).toBe("Shots:\n• A dog\n• A cat");
  });

  it("joins the lines of an email, and leaves a list, a poem and a conversation in theirs", () => {
    const mail = "A talk show host is just finishing up an interview with somebody\nwho says that politics was a bit of a side quest, and she nods as\nif that happened to everybody she knows.\n\nThen we cut.";
    expect(cleanPaste(mail)).toBe("A talk show host is just finishing up an interview with somebody who says that politics was a bit of a side quest, and she nods as if that happened to everybody she knows.\n\nThen we cut.");
    for (const each of [
      "- a dog that walks in and sits down on the couch by itself\n- a cat that was there already and does not like any of it\n- a host",
      "Host: and how do you brag about that to all of your friends\nBruno: we do not brag about that to any of our friends, ever\nHost: oh",
      "The dog walks in.\nIt sits.\nNobody says a word.",
    ]) expect(cleanPaste(each)).toBe(each);
  });

  it("leaves the space around a few words, and the line he ended", () => {
    expect(cleanPaste(" and a dog ")).toBe(" and a dog ");
    expect(cleanPaste("One\ntwo\n")).toBe("One\ntwo\n");
    // A piece of a text keeps apart from the words it goes between.
    expect(`A host speaks.${cleanPaste("\r\n\r\n\r\nThen he walks.  \r\nHe sits.")}`).toBe("A host speaks.\n\nThen he walks.\nHe sits.");
    expect(`A host${cleanPaste(" speaks.\nHe sits. \n \n\n")}Then`).toBe("A host speaks.\nHe sits.\n\nThen");
    expect(cleanPaste("  a dog.\nIt sits  ")).toBe(" a dog.\nIt sits ");
    expect(cleanPaste("\n\n ")).toBe("");
    expect(cleanPaste("👩‍🚀 lands")).toBe("👩‍🚀 lands");
  });
});
