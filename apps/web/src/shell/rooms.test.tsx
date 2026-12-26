import { act, cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DataOf } from "../protocol";
import { FilmPlayer } from "../player/player";
import { type Store, StoreProvider } from "../store";
import { openScene } from "../script/open";
import { openFilm, PROJECT } from "../test/film";
import { App } from "./App";
import { listenForKeys } from "./commands";
import { preloadAll, type ProjectType, roomIn, rooms, roomsFor } from "./rooms";
import { go, here, hrefOf, parsePlace, renamed, startRouter } from "./router";

let store: Store | undefined;
let stopKeys: () => void;

beforeEach(async () => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  localStorage.clear();
  sessionStorage.setItem("alm.launched", "1");
  stopKeys = listenForKeys();
  await preloadAll();
});
afterEach(() => {
  cleanup();
  stopKeys();
  store?.close();
  store = undefined;
  go("/");
});

async function open(href: string, project: Partial<DataOf<"project">> = {}): Promise<void> {
  ({ store } = await openFilm([
    { id: "s1", title: "The tree", beats: [{ id: "b1", line: "You rode into it.", advance: { type: "frames", frames: 48 } }] },
    { id: "s2", title: "The bike", beats: [{ id: "b2", line: "It is still there.", advance: { type: "frames", frames: 48 } }] },
  ], project));
  go(href);
  render(<StoreProvider store={store}><App /></StoreProvider>);
}
const tabs = () => within(screen.getByRole("navigation", { name: "Rooms" })).getAllByRole("link");
const address = () => location.pathname + location.search;

describe("the rooms", () => {
  it("follow the way a film is made, and each kind of project has only its own", () => {
    const labels = (type: ProjectType) => roomsFor(type).map(({ id, label }) => `${id}: ${label}`);
    expect(labels("commercial")).toEqual(["script: Script", "rough-cut: Rough Cut", "produce: Produce", "edit: Edit", "publish: Publish"]);
    expect(labels("presentation")).toEqual(["script: Script", "rough-cut: Rough Cut", "rehearse: Rehearse", "export: Export"]);
    expect([labels("image"), labels("meme")]).toEqual([["image: Image"], ["meme: Meme"]]);
    expect(rooms.filter(({ cuts }) => cuts).map(({ id }) => id)).toEqual(["edit", "publish"]);
    expect(rooms.filter(({ layout }) => layout === "solo").map(({ id }) => id)).toEqual(["meme", "image"]);
    expect(roomIn("presentation", "rehearse")).toMatchObject({ spoken: true, layout: "alone" });
  });

  it.each([
    ["commercial", ["Script", "Rough Cut", "Produce", "Edit", "Publish"]],
    ["presentation", ["Script", "Rough Cut", "Rehearse", "Export"]],
  ] as const)("stand in the bar of a %s in that order", async (type, labels) => {
    await open(`/p/${PROJECT}/rough-cut`, { type });
    expect(tabs().map((tab) => tab.textContent)).toEqual(labels);
  });
});

describe("an address from before the rooms had these names", () => {
  const SPOT = "scene=s1&beat=b1&shot=h1&note=n1&cut=c1&card=s1&open=scene&f=12&t=2.5";

  it.each([
    [`/p/p1/write?${SPOT}&view=pitches`, `/p/p1/script?${SPOT}&view=pitches`],
    [`/p/p1/board?${SPOT}&view=outline`, `/p/p1/rough-cut?${SPOT}&view=outline`],
    [`/p/p1/production?${SPOT}`, `/p/p1/produce?${SPOT}`],
    [`/p/p1/cut?${SPOT}&view=sound`, `/p/p1/edit?${SPOT}&view=sound`],
    [`/p/p1/review?${SPOT}`, `/p/p1/edit?${SPOT}&view=review`],
    [`/p/p1/review?${SPOT}&view=notes`, `/p/p1/edit?${SPOT}&view=review`],
    [`/p/p1/review?${SPOT}&view=compare`, `/p/p1/edit?${SPOT}&view=compare`],
    [`/p/p1/review?${SPOT}&view=log`, `/p/p1/edit?${SPOT}&view=log`],
    ["/p/p1/review", "/p/p1/edit?view=review"],
  ])("leads from %s to the room it is now, with everything else in it", (before, now) => {
    expect(renamed(before)).toBe(now);
    expect(parsePlace(before)).toEqual(parsePlace(now));
    const kept = now.includes("scene=") ? { scene: "s1", beat: "b1", shot: "h1", note: "n1", cut: "c1", card: "s1", open: "scene", f: 12, t: 2.5 } : {};
    expect(parsePlace(before)).toMatchObject({ at: kept });
  });

  it.each(["/", "/projects", "/library/cut", "/p/write", "/p/write?view=review", "/p/p1/script?view=pitches", "/p/p1/rough-cut", "/p/p1/constructor", "/project/p1/scene/s1?t=2"])("leaves %s alone", (href) => {
    expect(renamed(href)).toBe(href);
  });

  it("changes in the browser too, without another step for the back button", () => {
    history.pushState(null, "", "/p/p1/review?view=log&note=n1&t=2.5");
    const steps = history.length;
    startRouter();
    expect(address()).toBe("/p/p1/edit?view=log&note=n1&t=2.5");
    expect(history.length).toBe(steps);
    expect(here()).toMatchObject({ room: "edit", at: { view: "log", note: "n1", t: 2.5 } });
    go("/p/p1/board?view=shots");
    expect(address()).toBe("/p/p1/rough-cut?view=shots");
    expect(history.length).toBe(steps + 1);
  });

  it("opens its film on the same frame, in the room of today", async () => {
    await open(`/p/${PROJECT}/review?scene=s2&beat=b2&f=60`);
    await waitFor(() => expect(document.querySelector(".cut > .review .composer")).not.toBeNull());
    expect(tabs().find((tab) => tab.getAttribute("aria-current"))?.textContent).toBe("Edit");
    expect(screen.getByRole<HTMLInputElement>("radio", { name: "Review" }).checked).toBe(true);
    await waitFor(() => expect(here()).toMatchObject({ room: "edit", at: { view: "review", scene: "s2", beat: "b2", f: 60 } }));
  });

  it.each(["review", "review?view=log", "edit?view=review&open=guest-page&card=s1", "cut"])("goes from /%s to Rehearse in a talk, which has no Edit, and never to its script", async (old) => {
    const steps = history.length;
    await open(`/p/${PROJECT}/${old}${old.includes("?") ? "&" : "?"}scene=s2&note=n1`, { type: "presentation" });
    await screen.findByRole("region", { name: "Rehearsal" });
    await waitFor(() => expect(location.pathname).toBe(`/p/${PROJECT}/rehearse`));
    expect(here()).toMatchObject({ room: "rehearse", at: { scene: "s2", note: "n1" } });
    expect(["view", "open", "card"].filter((each) => new URLSearchParams(location.search).has(each))).toEqual([]);
    expect(history.length).toBe(steps + 1);
    expect(tabs().find((tab) => tab.getAttribute("aria-current"))?.textContent).toBe("Rehearse");
  });
});

describe("from one room to another", () => {
  const SPOT = { scene: "s2", beat: "b2", cut: "c1", note: "n1", f: 60 };
  const spotIn = (link: HTMLElement) => parsePlace(link.getAttribute("href") ?? "");
  /** Of a film that has no such cut, so that nothing takes it out of the address meanwhile. */
  const openAt = (own: string) => open(`/p/${PROJECT}/rough-cut?scene=s2&beat=b2&cut=c1&note=n1&f=60&${own}`);

  it("goes the frame and what he was at, and not how the room showed itself", async () => {
    await openAt("view=shots&open=scene&card=s1");
    const [current, ...others] = [tabs().find((tab) => tab.getAttribute("aria-current"))!, ...tabs().filter((tab) => !tab.getAttribute("aria-current"))];
    expect(others).toHaveLength(4);
    for (const tab of others) expect(spotIn(tab)).toEqual({ kind: "project", id: PROJECT, room: tab.textContent?.toLowerCase(), at: SPOT });
    // His own room is no way out of where he is.
    expect(spotIn(current)).toEqual({ kind: "project", id: PROJECT, room: "rough-cut", at: { ...SPOT, view: "shots", open: "scene", card: "s1" } });
    await userEvent.click(others.find((tab) => tab.textContent === "Script")!);
    expect(here()).toEqual({ kind: "project", id: PROJECT, room: "script", at: SPOT });
  });

  it("is the same with the keys", async () => {
    await openAt("view=shots&card=s1");
    await screen.findByRole("region", { name: "Rough Cut" });
    await userEvent.keyboard("{Alt>}{ArrowRight}{/Alt}");
    expect(here()).toEqual({ kind: "project", id: PROJECT, room: "produce", at: SPOT });
  });

  it("opens a scene in Rough Cut, and takes nothing that another room had open for its own", () => {
    go(`/p/${PROJECT}/edit?view=review&open=guest-page&f=60`);
    openScene("s2");
    expect(here()).toEqual({ kind: "project", id: PROJECT, room: "rough-cut", at: { scene: "s2", open: "scene" } });
    // In its own room it goes on from there.
    go(`/p/${PROJECT}/rough-cut?view=shots&scene=s2&open=scene&f=60`);
    openScene("s1", "history");
    expect(here()).toEqual({ kind: "project", id: PROJECT, room: "rough-cut", at: { view: "shots", scene: "s1", open: "history", f: 60 } });
  });
});

describe("the picture and the filmstrip", () => {
  const film = () => ({ stage: document.querySelector(".stage"), picture: document.querySelector(".alm-stage-frame"), strip: document.querySelector(".strip"), track: document.querySelector(".strip > *") });

  it("are the same ones in all five rooms, on the same frame", async () => {
    const made: FilmPlayer[] = [];
    const attach = FilmPlayer.prototype.attach;
    FilmPlayer.prototype.attach = function (this: FilmPlayer, ...args) {
      made.push(this);
      return attach.apply(this, args);
    };
    try {
      await open(`/p/${PROJECT}/script`);
      await screen.findAllByRole("textbox", { name: "Line" });
      await waitFor(() => expect(Object.values(film()).every(Boolean)).toBe(true));
      const before = film();
      const player = made[0];
      act(() => player?.seek(60));
      await waitFor(() => expect(here()).toMatchObject({ at: { scene: "s2", f: 60 } }));
      for (const label of ["Rough Cut", "Produce", "Edit", "Publish", "Script", "Edit"]) {
        await userEvent.click(tabs().find((tab) => tab.textContent === label)!);
        await waitFor(() => expect(tabs().find((tab) => tab.getAttribute("aria-current"))?.textContent).toBe(label));
        await waitFor(() => expect(screen.getByRole("region", { name: label }).childElementCount).toBeGreaterThan(0));
        for (const [name, element] of Object.entries(film())) expect(element, `${name} in ${label}`).toBe(before[name as keyof typeof before]);
        expect(player?.frame, label).toBe(60);
      }
      for (const lens of ["Sound", "Captions", "Review", "Picture"]) {
        await userEvent.click(screen.getByRole("radio", { name: lens }));
        expect(film()).toEqual(before);
        expect(player?.frame, lens).toBe(60);
      }
      expect(new Set(made).size).toBe(1);
    } finally {
      FilmPlayer.prototype.attach = attach;
    }
  });

  it("stay through both rooms of a talk that have them", async () => {
    await open(`/p/${PROJECT}/script`, { type: "presentation" });
    await waitFor(() => expect(film().picture).toBeTruthy());
    const { stage, strip } = film();
    for (const label of ["Rough Cut", "Rehearse", "Export"]) {
      await userEvent.click(tabs().find((tab) => tab.textContent === label)!);
      await waitFor(() => expect(tabs().find((tab) => tab.getAttribute("aria-current"))?.textContent).toBe(label));
      expect([film().stage, film().strip]).toEqual([stage, strip]);
    }
    expect(await screen.findByRole("button", { name: /^Export PowerPoint/ })).toBeTruthy();
    expect(hrefOf(here())).toContain("/export");
  });
});
