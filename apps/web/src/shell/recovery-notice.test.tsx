import { act, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, beforeEach, expect, it } from "vitest";
import { newId } from "../protocol";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import { RecoveryNotice } from "./RecoveryNotice";

const project = { type: "commercial", title: "The Window", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false };
let studio: FakeStudio;
let store: Store;

beforeEach(async () => {
  localStorage.clear();
  studio = new FakeStudio();
  await studio.write({ label: "Seed", ops: [{ op: "create", kind: "project", id: "p1", projectId: null, data: project }] });
  store = await Store.open({ database: `notice-${newId()}`, api: new Api(studio.fetch), pauseMs: 20 });
  store.start();
  await waitFor(() => expect(store.hasProject("p1")).toBe(true));
  render(
    <StoreProvider store={store}>
      <RecoveryNotice />
    </StoreProvider>,
  );
});
afterEach(() => store.close());

it("says what happened and where the file is, and stays until he has seen it", async () => {
  expect(screen.queryByRole("alertdialog")).toBeNull();
  act(() => studio.restore(1));
  if (studio.recovery) studio.recovery = { ...studio.recovery, backupAt: new Date(2026, 11, 24, 10, 15).toISOString(), salvaged: 12 };
  window.dispatchEvent(new Event("online"));
  const notice = await screen.findByRole("alertdialog", { name: "ALM came back from a backup" });
  expect(notice.textContent).toContain("Thursday, December 24 at 10:15");
  expect(notice.textContent).toContain("12 later changes could still be read");
  expect(notice.textContent).toContain("Spending is stopped.");
  expect(notice.textContent).toContain("/data/quarantine/1");

  studio.isDown = true;
  fireEvent.click(screen.getByRole("button"));
  await screen.findByRole("alert");
  studio.isDown = false;
  fireEvent.click(screen.getByRole("button"));
  await waitFor(() => expect(screen.queryByRole("alertdialog")).toBeNull());
  expect(studio.recovery).toBeNull();
});
