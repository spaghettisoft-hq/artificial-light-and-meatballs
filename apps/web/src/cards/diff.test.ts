// @vitest-environment node
import { expect, it } from "vitest";
import { difference } from "./diff";

const shown = (before: string, after: string): string => difference(before, after).map(({ text, is }) => (is === "same" ? text : is === "gone" ? `[-${text}-]` : `[+${text}+]`)).join("");

it("marks the words that went and came, and leaves the rest alone", () => {
  expect(shown("Felt thumb presses the talk button.", "His thumb presses the talk button in the app.")).toBe("[-Felt-][+His+] thumb presses the talk button[+ in the app+].");
  expect(shown("Lips barely moving.", "Lips barely moving. Sweating.")).toBe("Lips barely moving.[+ Sweating.+]");
  expect(shown("Ump called me safe. Over.", "Ump called me safe. Over.")).toBe("Ump called me safe. Over.");
  expect(shown("The ump called me safe. Twice. Over.", "The ump called me safe. Over.")).toBe("The ump called me safe. [-Twice. -]Over.");
});

it("shows another sentence as a whole", () => {
  expect(shown("Because your bridges go nowhere.", "I like boats.")).toBe("[-Because your bridges go nowhere.-][+ I like boats.+]");
  expect(shown("", "Out at second.")).toBe("[+Out at second.+]");
  expect(shown("Out at second.", "")).toBe("[-Out at second.-]");
});
