// @vitest-environment node
import { expect, it } from "vitest";
import { kitGaps } from "./kit-words";
import type { Product } from "./products";

const gaps = (data: Partial<Record<"look" | "product" | "humor" | "voice", string>>) => kitGaps({ name: "Whistle-Stop", kit: { data: { voice: "", ...data } } } as unknown as Product);

it("names only what nobody has told the writers, with the name once", () => {
  expect(gaps({ look: "Orange" })).toEqual({ words: "The writers know how Whistle-Stop looks. Nobody has told them what it is, what’s funny here or how it talks.", first: "product" });
  expect(gaps({ look: "Orange", product: "An app", voice: "Dry" })).toEqual({ words: "The writers know how Whistle-Stop looks, what it is and how it talks. Nobody has told them what’s funny here.", first: "humor" });
  expect(gaps({ humor: " " })?.words).toBe("Nobody has told the writers how Whistle-Stop looks, what it is, what’s funny here or how it talks.");
  expect(gaps({ humor: "Over." })?.words).toBe("The writers know what’s funny here. Nobody has told them how Whistle-Stop looks, what it is or how it talks.");
  expect(gaps({ look: "a", product: "b", humor: "c", voice: "d" })).toBeUndefined();
});
