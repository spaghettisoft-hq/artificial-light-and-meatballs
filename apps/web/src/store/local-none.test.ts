import { afterEach, expect, it, vi } from "vitest";
import { keepLocal, readLocal } from "./local";

afterEach(() => vi.restoreAllMocks());

it("says so when a device keeps nothing at all, and has it until the page closes", () => {
  vi.spyOn(Storage.prototype, "setItem").mockImplementation(() => {
    throw new DOMException("No.", "SecurityError");
  });
  expect(keepLocal("idea", "A dog")).toBe(false);
  expect(readLocal("idea")).toBe("A dog");
});
