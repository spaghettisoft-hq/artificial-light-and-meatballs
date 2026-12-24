import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ProjectFilm } from "../../player/project/project-film";
import { type Store, StoreProvider } from "../../store";
import { openFilm, PROJECT, settled } from "../../test/film";
import { makeCut } from "../actions";
import { Desk } from "../desk";
import { CaptionList } from "./CaptionList";
import { CaptionOnPicture } from "./CaptionOnPicture";

let store: Store;
let film: ProjectFilm;
let desk: Desk;
let leave: () => void;

beforeEach(async () => {
  const advance = { type: "frames" as const, frames: 48 };
  ({ store } = await openFilm([{ id: "s1", title: "Kitchen", beats: [{ id: "b1", line: "It is not ready.", advance }, { id: "b2", line: "Now it is.", advance }] }]));
  film = new ProjectFilm(store, PROJECT);
  makeCut(store, film);
  desk = new Desk(store, film, () => undefined);
  leave = desk.open();
});
afterEach(async () => {
  cleanup();
  leave();
  film.dispose();
  await settled(store);
  store.close();
});

it("follows the film while a time button has focus, and not while he types", () => {
  const follow = vi.fn();
  Element.prototype.scrollIntoView = follow;
  render(<StoreProvider store={store}><CaptionList desk={desk} projectFilm={film} /></StoreProvider>);
  const [first] = screen.getAllByRole("button", { name: /^Play from/ });
  act(() => first?.focus());
  follow.mockClear();
  act(() => desk.player.seek(60));
  expect(follow).toHaveBeenCalledTimes(1);
  act(() => screen.getAllByRole("textbox")[0]?.focus());
  act(() => desk.player.seek(0));
  expect(follow).toHaveBeenCalledTimes(1);
});

it("leaves Enter to the keyboard that is still composing a word", () => {
  render(<StoreProvider store={store}><CaptionOnPicture desk={desk} /></StoreProvider>);
  const line = screen.getByRole("textbox", { name: "Caption" });
  for (const key of ["Enter", "Escape"]) {
    expect(fireEvent.keyDown(line, { key, isComposing: true })).toBe(true);
    expect(fireEvent.keyDown(line, { key })).toBe(false);
  }
});
