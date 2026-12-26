import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { go } from "../shell/router";
import { type Store, StoreProvider } from "../store";
import { openFilm, PROJECT } from "../test/film";
import ExportRoom from "./ExportRoom";

let store: Store;
const show = () => render(<StoreProvider store={store}><ExportRoom projectId={PROJECT} /></StoreProvider>);

beforeEach(() => go(`/p/${PROJECT}/export`));
afterEach(() => {
  cleanup();
  store.close();
  go("/");
});

it("leads to the script while there is no slide", async () => {
  ({ store } = await openFilm([], { type: "presentation" }));
  show();
  expect((await screen.findByRole("link", { name: "Write the first line" })).getAttribute("href")).toBe(`/p/${PROJECT}/script`);
  expect(screen.queryByRole("button", { name: /^Export/ })).toBeNull();
});

it("makes a PowerPoint or a PDF of the slides, one at a time, and says why when it can't", async () => {
  const cue = { advance: { type: "cue" as const } };
  ({ store } = await openFilm([{ id: "s1", title: "Low heat", beats: [{ id: "b1", line: "One.", ...cue }, { id: "b2", line: "Two.", ...cue }] }], { type: "presentation" }));
  await waitFor(() => expect(store.status).toBe("live"));
  let refuse = (_: Error): void => undefined;
  const make = vi.spyOn(store.api, "createJob").mockImplementation(() => new Promise((_, reject) => (refuse = reject)));
  show();
  expect(await screen.findByRole("heading", { name: "2 slides" })).toBeTruthy();
  await userEvent.click(screen.getByRole("button", { name: /^Export PDF/ }));
  await waitFor(() => expect(make).toHaveBeenCalledWith(expect.objectContaining({ type: "render", projectId: PROJECT, input: { preset: "pdf" } })));
  expect(screen.getByRole("status").textContent).toBe("Making the PDF");
  expect(screen.getByRole<HTMLButtonElement>("button", { name: /^Export PowerPoint/ }).disabled).toBe(true);
  act(() => refuse(new Error("gone")));
  expect((await screen.findByRole("alert")).textContent).toMatch(/out of reach/);
  await userEvent.click(screen.getByRole("button", { name: /^Export PowerPoint/ }));
  await waitFor(() => expect(make).toHaveBeenLastCalledWith(expect.objectContaining({ input: { preset: "pptx" } })));
});
