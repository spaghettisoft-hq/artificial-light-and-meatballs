import { act, renderHook, waitFor } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { ProjectFilm } from "../../player/project/project-film";
import { StoreProvider } from "../../store";
import { openFilm, PROJECT, settled } from "../../test/film";
import { makeCut } from "../actions";
import { Desk } from "../desk";
import { useExport } from "./use-export";

it("says so when the studio would not start an export that had nothing in its way", async () => {
  const { store } = await openFilm([{ id: "s1", title: "Kitchen", beats: [{ id: "b1", line: "It is not ready.", advance: { type: "frames", frames: 48 } }] }]);
  const film = new ProjectFilm(store, PROJECT);
  const cut = store.get("cut", makeCut(store, film));
  if (!cut) throw new Error("There is no cut.");
  await settled(store);
  const desk = new Desk(store, film, vi.fn());
  vi.spyOn(store.api, "checkExport").mockResolvedValue([]);
  const refusal = Object.assign(new Error("There is no room left for files."), { name: "RequestError" });
  // The answer takes a moment, as it does from a real studio.
  vi.spyOn(store.api, "createJob").mockImplementation(() => new Promise((_, reject) => setTimeout(() => reject(refusal), 30)));
  const { result } = renderHook(() => useExport(desk, cut, { files: ["web"], audience: "public", burn: false }, { framed: [], isApproved: false }), { wrapper: ({ children }) => <StoreProvider store={store}>{children}</StoreProvider> });
  act(() => result.current.start());
  await waitFor(() => expect(store.notice?.text).toBe("There is no room left for files."));
  await waitFor(() => expect(result.current.isChecking).toBe(false));
  expect(store.api.createJob).toHaveBeenCalledOnce();
  film.dispose();
  store.close();
});
