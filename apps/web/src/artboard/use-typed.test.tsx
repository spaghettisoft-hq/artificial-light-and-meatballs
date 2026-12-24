import { act, cleanup, render, renderHook, screen, waitFor } from "@testing-library/react";
import { type ReactNode, useState } from "react";
import { afterEach, expect, it } from "vitest";
import { newId } from "../protocol";
import { Api, Store, StoreProvider } from "../store";
import { useTyped } from "./use-typed";

const CUT = "c1";
const stores: Store[] = [];
afterEach(() => {
  cleanup();
  for (const store of stores.splice(0)) store.close();
});

/** Another tab on the same device. */
async function tab(database: string): Promise<Store> {
  const store = await Store.open({ database, api: new Api(() => Promise.reject(new TypeError("offline"))) });
  stores.push(store);
  return store;
}

/** A picture with two lines, and what it has to ask him about them. */
function Picture({ steps }: { steps: [string, string][] }) {
  const [lines, setLines] = useState<Record<string, string>>({ head: "Theirs", words: "Theirs too" });
  const [met, setMet] = useState<Record<string, string>>({});
  useTyped(CUT, (typed) => {
    for (const [slot, { words, base }] of Object.entries(typed)) {
      steps.push([slot, words]);
      if (lines[slot] !== base) setMet({ ...met, [slot]: lines[slot] ?? "" });
      setLines({ ...lines, [slot]: words });
    }
    return true;
  }, (slot) => lines[slot]);
  return <output>{JSON.stringify({ lines, met })}</output>;
}

it("restores what two tabs left line by line, the newest last, and forgets nothing it has to ask about", async () => {
  const database = `typed-${newId()}`;
  const [one, two, here] = [await tab(database), await tab(database), await tab(database)];
  const later = () => new Promise((resolve) => setTimeout(resolve, 5));
  one.typed.keep({ cutId: CUT, slot: "head", words: "Notice", before: "", says: "Theirs" });
  await later();
  two.typed.keep({ cutId: CUT, slot: "words", words: "the older line", before: "", says: "Theirs too" });
  await later();
  one.typed.keep({ cutId: CUT, slot: "words", words: "the newest line", before: "", says: "Theirs too" });
  const steps: [string, string][] = [];
  render(
    <StoreProvider store={here}>
      <Picture steps={steps} />
    </StoreProvider>,
  );
  await waitFor(() => expect(steps).toHaveLength(3));
  expect(steps).toEqual([["head", "Notice"], ["words", "the older line"], ["words", "the newest line"]]);
  const shown = JSON.parse(screen.getByRole("status").textContent ?? "{}");
  expect(shown.lines).toEqual({ head: "Notice", words: "the newest line" });
  expect(shown.met).toEqual({ head: "Theirs", words: "the older line" });
  await waitFor(async () => expect(await here.typed.take(() => true)).toEqual([]));
});

it("keeps what the cut says that the line is filed under, though he is on the next version by now", async () => {
  const here = await tab(`typed-${newId()}`);
  // His first words made a version of an approved cut, and the page has not moved there yet.
  const saved: Record<string, string> = { [CUT]: "The approved line", next: "Half" };
  const wrapper = ({ children }: { children: ReactNode }) => <StoreProvider store={here}>{children}</StoreProvider>;
  const { result } = renderHook(() => useTyped(CUT, () => true, (_slot, cutId = "next") => saved[cutId]), { wrapper });
  act(() => result.current.type("words", "Half a", "Half"));
  expect(here.typed.on(CUT)).toMatchObject([{ words: "Half a", says: "The approved line" }]);
});
