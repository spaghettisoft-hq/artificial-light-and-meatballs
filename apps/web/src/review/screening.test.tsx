import { cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it } from "vitest";
import { type ProjectFilm, useProjectFilm } from "../player";
import { listenForKeys } from "../shell/commands";
import { type Store, StoreProvider } from "../store";
import { openFilm, PROJECT } from "../test/film";
import { Screening } from "./Screening";

/*
 * In a file of its own, because the player of a film lives on for a few seconds after a test, with the store
 * of that test. That one has none of these cuts.
 */

let store: Store;
let film: ProjectFilm;
let stopKeys: () => void;

function WithFilm({ children }: { children: (film: ProjectFilm) => React.ReactNode }) {
  film = useProjectFilm(PROJECT);
  return children(film);
}
const show = (children: (film: ProjectFilm) => React.ReactNode) =>
  render(
    <StoreProvider store={store}>
      <WithFilm>{children}</WithFilm>
    </StoreProvider>,
  );

beforeEach(async () => {
  localStorage.clear();
  ({ store } = await openFilm([{ id: "s1", title: "The tree" }]));
  stopKeys = listenForKeys();
});
afterEach(() => {
  cleanup();
  stopKeys();
  store.close();
});

it("keeps what was begun over one cut out of another, and gives it back over its own", async () => {
  const cut = (name: string, number: number) => ({
    name, number, status: "draft" as const, basis: {}, format: { width: 1920, height: 1080, fps: 24 },
    sections: [{ id: `${name}-card`, type: "card" as const, frames: 240, template: "title", text: { title: name } }],
    mix: { tracks: [], scores: [], duckDb: -12, targetLufs: -16 },
  });
  const ids = { a: "", b: "" };
  store.change("Two cuts", (tx) => {
    ids.a = tx.create("cut", { projectId: PROJECT, data: cut("A", 1) });
    ids.b = tx.create("cut", { projectId: PROJECT, data: cut("B", 2) });
  });
  const screenIt = (cutId: string) =>
    show((each) => {
      each.show(cutId);
      return <Screening projectFilm={each} onLeave={() => undefined} />;
    });
  const words = () => screen.findByRole<HTMLTextAreaElement>("textbox", { name: "In your own words" });
  const stop = async () => {
    await waitFor(() => expect(film.player.getState().status).toBe("playing"));
    await userEvent.keyboard(" ");
  };
  let page = screenIt(ids.a);
  await stop();
  await userEvent.type(await words(), "Too slow");
  page.unmount();

  page = screenIt(ids.b);
  await stop();
  expect((await words()).value).toBe("");
  await userEvent.type(await words(), "Better");
  await userEvent.click(screen.getByRole("button", { name: "Leave it" }));
  page.unmount();

  screenIt(ids.a);
  expect((await words()).value).toBe("Too slow");
  await userEvent.click(screen.getByRole("button", { name: "Leave it" }));
  expect(new Map(store.list("note", PROJECT).map(({ data }) => [data.body, data.target.cutId]))).toEqual(new Map([["Better", ids.b], ["Too slow", ids.a]]));
});
