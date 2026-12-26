// @vitest-environment node
import { expect, it, vi } from "vitest";
import { openFilm, PROJECT } from "../test/film";
import { everythingSent } from "./ExportTalk";

it("sends his last words before it asks for the file", async () => {
  const { store, studio } = await openFilm([{ id: "s1", beats: [{ id: "b1", line: "Old." }] }]);
  await vi.waitFor(() => expect(store.status).toBe("live"));
  store.edit("beat", "b1", "line", "New.");
  await everythingSent(store, PROJECT);
  expect(studio.entities.get("b1")?.data).toMatchObject({ line: "New." });
  store.close();
});

it("is not held up by an edit in another film, and says so when one here waits for him", async () => {
  const { store } = await openFilm([{ id: "s1", beats: [{ id: "b1", line: "Old." }] }]);
  await vi.waitFor(() => expect(store.status).toBe("live"));
  const unsent = vi.spyOn(store, "unsentIn");
  unsent.mockImplementation((id) => (id === PROJECT ? "nothing" : "held"));
  await everythingSent(store, PROJECT);
  unsent.mockReturnValue("held");
  await expect(everythingSent(store, PROJECT)).rejects.toThrow(/waits for your decision/);
  store.close();
});
