import { beforeEach, expect, it, vi } from "vitest";

/** Another tab, or this one after a reload: the same device, and nothing in memory. */
async function openPage({ reload = false } = {}) {
  vi.resetModules();
  if (!reload) sessionStorage.clear();
  const page = await import("./words-draft");
  // Pages that open in the same millisecond have no order.
  await new Promise((resolve) => setTimeout(resolve, 3));
  return page;
}
const left = () => Object.keys(localStorage).filter((key) => key.startsWith("alm.draft.memes."));

beforeEach(() => localStorage.clear());

it("two tabs never write over each other's words", async () => {
  const [one, two] = [await openPage(), await openPage()];
  two.keepWords("p", "about my boss");
  one.keepWords("p", "meaner");
  expect([one.readWords("p"), two.readWords("p")]).toEqual(["meaner", "about my boss"]);
  expect(one.takeWords("p")).toBe("meaner");
  // The second one crashes, and its words are still here.
  expect((await openPage()).readWords("p")).toBe("about my boss");
});

it("words he erased stay erased after a reload", async () => {
  const page = await openPage();
  page.keepWords("p", "he mows");
  page.keepWords("p", "");
  expect((await openPage({ reload: true })).readWords("p")).toBe("");
});

it("words come back after a crash or a reload, and are gone for good once they are sent", async () => {
  (await openPage()).keepWords("p", "he mows");
  const second = await openPage();
  second.keepWords("p", `${second.readWords("p")} at 6:40`);
  const third = await openPage({ reload: true });
  expect(third.takeWords("p")).toBe("he mows at 6:40");
  expect(left()).toEqual([]);
  expect((await openPage()).readWords("p")).toBe("");
});

it("sending words that came from another tab leaves what that tab wrote since", async () => {
  const first = await openPage();
  first.keepWords("p", "he mows");
  const second = await openPage();
  expect(second.readWords("p")).toBe("he mows");
  first.keepWords("p", "he mows, with a headlamp");
  second.takeWords("p");
  expect((await openPage()).readWords("p")).toBe("he mows, with a headlamp");
});

it("words that went into a change stay on the device until that is safe, and what he types meanwhile stays too", async () => {
  const page = await openPage();
  let land: () => void = () => undefined;
  page.keepWords("p", "he mows");
  expect(page.takeWords("p", (work) => (land = work))).toBe("he mows");
  expect(page.readWords("p")).toBe("");
  // A crash now has them again.
  expect((await openPage({ reload: true })).readWords("p")).toBe("he mows");
  page.keepWords("p", "meaner");
  land();
  expect((await openPage({ reload: true })).readWords("p")).toBe("meaner");
});
