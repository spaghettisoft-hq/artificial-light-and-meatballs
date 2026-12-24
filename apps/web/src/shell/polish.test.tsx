// Small things a review found, each with the reason it matters.
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { ratioOf } from "../projects/film-facts";
import { newId } from "../protocol";
import { Api, Store, StoreProvider } from "../store";
import { App } from "./App";
import { go } from "./router";
import { useKeptScroll } from "./scroll";
import { StatusLine } from "./StatusLine";

const project = { type: "commercial", title: "Tall tale", stage: "idea", workspace: "studio", fps: 24, aspect: "9:16", archived: false } as const;
let store: Store;

beforeEach(async () => {
  localStorage.clear();
  sessionStorage.setItem("alm.launched", "1");
  store = await Store.open({ database: `polish-${newId()}`, api: new Api(() => Promise.reject(new TypeError("offline"))) });
});

afterEach(() => {
  vi.useRealTimers();
  cleanup();
  store.close();
});

const show = (node: React.ReactNode) => render(<StoreProvider store={store}>{node}</StoreProvider>);

it("does not promise a device that never synced that everything is here", async () => {
  vi.useFakeTimers();
  store.setStatus("offline");
  show(<StatusLine />);
  act(() => void vi.advanceTimersByTime(6000));
  expect(screen.getByRole("status").textContent).toBe("");
  act(() => store.take([], { cursor: 1 }));
  act(() => void vi.advanceTimersByTime(6000));
  expect(screen.getByRole("status").textContent).toContain("Everything here is on this device");
});

it.each(["/", "/projects", "/p/some-film"])("says the studio is unplugged at %s on a device that never synced", async (href) => {
  go(href);
  store.setStatus("offline");
  show(<App />);
  expect(await screen.findByText(/The studio is unplugged/)).toBeDefined();
  expect(screen.queryByText(/not on the shelf/)).toBeNull();
});

it("opens a film from its title, and shows it in its own shape", async () => {
  store.change("Make", (tx) => tx.create("project", { id: "tall", projectId: null, data: project }));
  go("/projects");
  show(<App />);
  const title = await waitFor(() => document.querySelector<HTMLAnchorElement>(".cover h3 a") ?? Promise.reject(new Error("no title")));
  expect(title.getAttribute("href")).toBe("/p/tall");
  expect(Number.parseFloat(document.querySelector<HTMLElement>(".cover-frame")?.style.aspectRatio ?? "")).toBeCloseTo(9 / 16);
  expect(ratioOf({ aspect: "4:5" })).toBeCloseTo(0.8);
});

it("gives a film that is only a finished cut its player, and one with nothing its name", async () => {
  store.change("Make", (tx) => tx.create("project", { id: "bare", projectId: null, data: project }));
  go("/p/bare");
  show(<App />);
  await waitFor(() => expect(document.querySelector(".stage .title-card")).not.toBeNull());
  expect(document.querySelector(".strip")).toBeNull();
  const mix = { tracks: [], scores: [], duckDb: 0, targetLufs: -14 };
  const format = { width: 1080, height: 1920, fps: 24 };
  const data = { name: "Final", number: 1, status: "ready", sections: [], mix, format, basis: {} } as const;
  act(() => void store.change("Import", (tx) => tx.create("cut", { projectId: "bare", data: { ...data, sections: [] } })));
  await waitFor(() => expect(document.querySelector(".strip")).not.toBeNull());
});

function Page() {
  return <div data-testid="page" ref={useKeptScroll("page")} />;
}

it("keeps a scroll position that was still settling when the director left", () => {
  const { unmount } = render(<Page />);
  const page = screen.getByTestId("page");
  Object.defineProperty(page, "scrollTop", { value: 420, configurable: true });
  page.dispatchEvent(new Event("scroll"));
  unmount();
  // What a browser reports for an element that is no longer on the page.
  Object.defineProperty(page, "scrollTop", { value: 0 });
  page.dispatchEvent(new Event("scroll"));
  expect(localStorage.getItem("alm.scroll.page")).toBe("420");
});
