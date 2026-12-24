import { expect, it } from "vitest";
import { newId } from "../protocol";
import { localSaved, restoreLocal } from "../store/local";
import { keep, kept } from "./kept";

it("has the words after a browser was killed that had not written them down", async () => {
  localStorage.clear();
  const database = newId();
  await restoreLocal(database);
  keep("note", "It is too");
  const then = Object.entries({ ...localStorage }).map(([key, text]) => [key, String(text)] as const);
  keep("note", "It is too loud");
  await localSaved();
  localStorage.clear();
  for (const [key, text] of then) localStorage.setItem(key, text);
  await restoreLocal(database);
  expect(kept("note")).toBe("It is too loud");
  keep("note", null);
  expect(kept("note")).toBeNull();
});
