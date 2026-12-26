import { act, render } from "@testing-library/react";
import { expect, it } from "vitest";
import type { FilmPlayer } from "../player/player";
import { useProjectFilm } from "../player/project/project-film";
import { go, here } from "../shell/router";
import { StoreProvider } from "../store";
import { timesOf } from "../story/read";
import { openFilm, PROJECT } from "../test/film";
import WriteRoom from "./WriteRoom";

it("moves the mark with the playhead, and lights no line while the film rests", async () => {
  const { store } = await openFilm([
    { id: "s1", title: "The kitchen", beats: [{ id: "b1", line: "Is it ready?" }] },
    { id: "s2", title: "The street", beats: [{ id: "b2", line: "It rains." }, { id: "b3", line: "It stops." }] },
  ]);
  let player: FilmPlayer | undefined;
  const Probe = () => {
    player = useProjectFilm(PROJECT).player;
    return null;
  };
  go(`/p/${PROJECT}/script`);
  render(
    <StoreProvider store={store}>
      <WriteRoom projectId={PROJECT} />
      <Probe />
    </StoreProvider>,
  );
  const at = timesOf(store, PROJECT).beats.get("b3")?.at ?? 0;
  act(() => player?.seek(at));
  const place = here();
  expect(place.kind === "project" && place.at).toMatchObject({ scene: "s2", beat: "b3" });
  expect(document.querySelector(".beat[data-current]")?.getAttribute("data-beat")).toBe("b3");
  expect(document.querySelector("[data-spoken]")).toBeNull();
  store.close();
});
