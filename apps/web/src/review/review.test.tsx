import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { isMac } from "../ui/keys";
import { type ProjectFilm, useProjectFilm } from "../player";
import { listenForKeys, registerCommands } from "../shell/commands";
import { go, projectHref } from "../shell/router";
import { undoCommands } from "../shell/undo";
import { type Store, StoreProvider } from "../store";
import { rankBetween } from "../protocol";
import { openFilm, PROJECT, settled } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { keep, kept } from "../shell/kept";
import { dismissNote, leaveNote, NO_REASON, explainDismissal, explainUnfinished, sendNotes, whyName } from "./actions";
import type { Note } from "./note-stage";
import CutRoom from "../cut/CutRoom";
import { Screening } from "./Screening";
import { WhyNot } from "./WhyNot";

let store: Store;
let studio: FakeStudio;
let film: ProjectFilm;
let stopKeys: () => void;

function WithFilm({ children }: { children?: (film: ProjectFilm) => React.ReactNode }) {
  film = useProjectFilm(PROJECT);
  return children?.(film) ?? null;
}
const show = (children: (film: ProjectFilm) => React.ReactNode) =>
  render(
    <StoreProvider store={store}>
      <WithFilm>{children}</WithFilm>
    </StoreProvider>,
  );
const room = () => show(() => <CutRoom projectId={PROJECT} />);

const noteAt = (id: string): Note => {
  const note = store.get("note", id);
  if (!note) throw new Error("No such note.");
  return note;
};
const write = (body: string, sceneId: string) => leaveNote(store, PROJECT, { body, target: { sceneId, start: 0 }, source: "owner" });
async function finish(ids: readonly string[]): Promise<void> {
  sendNotes(store, PROJECT, ids.map(noteAt));
  await settled(store);
  await studio.write({ label: "Done", ops: ids.map((id) => ({ op: "patch" as const, id, baseRev: noteAt(id).rev, patch: { state: "done", reply: "Slower." } })) });
  await waitFor(() => expect(ids.every((id) => noteAt(id).data.state === "done")).toBe(true));
}

beforeEach(async () => {
  localStorage.clear();
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  ({ store, studio } = await openFilm([{ id: "s1", title: "The tree" }, { id: "s2", title: "The bike" }, { id: "s3", title: "The end" }]));
  go(projectHref(PROJECT, { view: "review" }, "edit"));
  stopKeys = listenForKeys();
});
afterEach(() => {
  cleanup();
  stopKeys();
  store.close();
  go("/");
});

const reply = () => screen.findByRole<HTMLTextAreaElement>("textbox", { name: "Say what is still wrong" });

describe("a reply he has not finished", () => {
  it("waits with its note while he looks at another, and the note waits with it", async () => {
    const ids = [write("Too fast", "s1"), write("Too loud", "s2")];
    await finish(ids);
    room();
    await userEvent.click(await screen.findByRole("button", { name: "Too fast" }));
    await userEvent.type(await reply(), "Still too f");
    // Long enough that he has looked at it.
    await new Promise((resolve) => setTimeout(resolve, 1000));
    await userEvent.click(screen.getByRole("button", { name: "Too loud" }));
    await waitFor(async () => expect((await reply()).value).toBe(""));
    await userEvent.click(screen.getByRole("button", { name: "Too fast" }));
    expect((await reply()).value).toBe("Still too f");
    expect(noteAt(ids[0] ?? "").data.state).toBe("done");
  });

  it("survives a reload, and is gone once it is sent", async () => {
    const [id = ""] = [write("Too fast", "s1")];
    await finish([id]);
    const page = room();
    await userEvent.click(await screen.findByRole("button", { name: "Too fast" }));
    await userEvent.type(await reply(), "Still too f");
    page.unmount();
    room();
    const field = await reply();
    expect(field.value).toBe("Still too f");
    await userEvent.type(field, "ast{Enter}");
    expect(noteAt(id).data).toMatchObject({ state: "sent", body: "Too fast\nStill too fast" });
    expect(Object.keys(localStorage).filter((key) => key.includes(id))).toEqual([]);
  });
});

it("goes to a note's frame from Cmd+K, even when the room was opened on a frame", async () => {
  const id = write("Lose the bike", "s2");
  go(projectHref(PROJECT, { view: "review", f: 5 }, "edit"));
  room();
  await screen.findByRole("textbox", { name: "Note" });
  act(() => film.player.seek(5));
  act(() => go(projectHref(PROJECT, { view: "review", note: id }, "edit")));
  const at = film.player.getState().film?.scenes.find((scene) => scene.id === "s2")?.at;
  expect(at).toBeGreaterThan(5);
  await waitFor(() => expect(film.player.frame).toBe(at));
});

it("still offers a way out after a reaction to the last frame", async () => {
  let left = false;
  show((each) => {
    if (each.player.frame === 0) each.player.seek(Number.MAX_SAFE_INTEGER);
    return <Screening projectFilm={each} onLeave={() => (left = true)} />;
  });
  act(() => film.player.seek((film.player.getState().film?.frames ?? 0) - 4));
  act(() => film.player.play());
  await waitFor(() => expect(film.player.getState().status).toBe("ended"));
  await userEvent.type(await screen.findByRole("textbox", { name: "In your own words" }), "Again");
  await userEvent.click(screen.getByRole("button", { name: "Ha!" }));
  expect(store.list("note", PROJECT).map(({ data }) => data.body)).toEqual(["Ha! Again"]);
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "In your own words" }).value).toBe("");
  expect(screen.getByRole("button", { name: "Watch again" })).toBeDefined();
  await userEvent.click(screen.getByRole("button", { name: "Lights up" }));
  expect(left).toBe(true);
});

it("asks nothing while it plays, also when the film had run to its end in the room before", async () => {
  const page = show(() => null);
  await waitFor(() => expect(film.player.getState().film?.frames).toBeGreaterThan(60));
  act(() => film.player.seek((film.player.getState().film?.frames ?? 0) - 2));
  act(() => film.player.play());
  await waitFor(() => expect(film.player.getState().status).toBe("ended"));
  page.unmount();
  show((each) => <Screening projectFilm={each} onLeave={() => undefined} />);
  expect(film.player.getState().status).toBe("playing");
  expect(screen.queryByRole("textbox", { name: "In your own words" })).toBeNull();
  // Whoever says something has stopped it, so their words and the picture are about the same frame.
  await userEvent.keyboard(" ");
  await screen.findByRole("textbox", { name: "In your own words" });
  expect(film.player.getState().status).toBe("paused");
});

it("keeps a reaction somebody had begun, with the moment it is about, until it is said", async () => {
  const watch = () => show((each) => <Screening projectFilm={each} onLeave={() => undefined} />);
  const words = () => screen.findByRole<HTMLTextAreaElement>("textbox", { name: "In your own words" });
  let page = watch();
  /** Space stops the film and asks. It is a short one, and asks by itself when it is over. */
  const stop = async () => {
    if (!screen.queryByRole("textbox", { name: "In your own words" })) await userEvent.keyboard(" ");
  };
  await waitFor(() => expect(film.player.getState().status).toBe("playing"));
  act(() => film.player.seek(7));
  await stop();
  await userEvent.type(await words(), "The goose is");
  await userEvent.type(screen.getByRole("textbox", { name: "Your first name" }), "Mia");
  expect(film.player.getState().status).toBe("paused");
  const at = film.player.frame;
  // The page closes, or somebody puts the lights up.
  page.unmount();
  // The film goes on in the room behind it.
  act(() => film.player.seek(0));
  act(() => film.player.play());
  page = watch();
  expect((await words()).value).toBe("The goose is");
  expect(screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Your first name" }).value).toBe("Mia");
  await waitFor(() => expect([film.player.frame, film.player.getState().status]).toEqual([at, "paused"]));
  // A tap beside the field lets the film go on, and the words are there at the next stop.
  await userEvent.click(screen.getByRole("button", { name: "Carry on" }));
  act(() => film.player.seek(60));
  await stop();
  const later = film.player.frame;
  expect(later).toBeGreaterThanOrEqual(60);
  await userEvent.type(await words(), " me");
  // The face is about what is on screen now, and the words are about the goose.
  await userEvent.click(screen.getByRole("button", { name: "Ha!" }));
  const said = store.list("note", PROJECT).map(({ data }) => [data.body, data.target.start, data.target.sceneId]);
  const place = (frame: number) => {
    const scene = film.player.getState().film?.scenes.findLast((each) => each.at <= frame);
    return [frame - (scene?.at ?? 0), scene?.id];
  };
  // Both are made in the same moment, so either can be first in the list.
  expect(new Map(said.map(([body, ...where]) => [body, where]))).toEqual(new Map([["The goose is me", place(at)], ["Ha!", place(later)]]));
  await waitFor(() => expect(kept(`screening.${PROJECT}`)).toBeNull());
  page.unmount();
});

it("finds the moment of unfinished words again after the film got longer before it", async () => {
  const watch = () => show((each) => <Screening projectFilm={each} onLeave={() => undefined} />);
  const words = () => screen.findByRole<HTMLTextAreaElement>("textbox", { name: "In your own words" });
  const second = () => film.player.getState().film?.scenes.find(({ id }) => id === "s2")?.at ?? 0;
  let page = watch();
  await waitFor(() => expect(film.player.getState().status).toBe("playing"));
  const before = second();
  act(() => film.player.pause());
  act(() => film.player.seek(before + 5));
  // Space lets it go on, and stops it again a moment later.
  await userEvent.keyboard(" ");
  await userEvent.keyboard(" ");
  await userEvent.type(await words(), "Why a bike");
  const into = film.player.frame - before;
  page.unmount();
  act(() => void store.change("A new start", (tx) => void tx.create("scene", { projectId: PROJECT, data: { order: rankBetween(null, "a0"), title: "The park", status: "open", action: "", sound: "" } })));

  page = watch();
  expect((await words()).value).toBe("Why a bike");
  await waitFor(() => expect(second()).toBeGreaterThan(before));
  await waitFor(() => expect(film.player.frame).toBe(second() + into));
  await userEvent.click(screen.getByRole("button", { name: "Leave it" }));
  expect(store.list("note", PROJECT).map(({ data }) => [data.body, data.target.sceneId, data.target.start])).toEqual([["Why a bike", "s2", into]]);
  page.unmount();

  // What a page of the first version left behind has only a frame.
  await waitFor(() => expect(kept(`screening.${PROJECT}`)).toBeNull());
  keep(`screening.${PROJECT}`, JSON.stringify({ text: "Again", name: "Mia", frame: second() + 3 }));
  page = watch();
  expect((await words()).value).toBe("Again");
  await waitFor(() => expect(film.player.frame).toBe(second() + 3));
  await userEvent.click(screen.getByRole("button", { name: "Leave it" }));
  expect(store.list("note", PROJECT).find(({ data }) => data.body === "Again")?.data.target).toMatchObject({ sceneId: "s2", start: 3 });
  page.unmount();
});

it("makes one step of the reason for a dismissal, however often he stops to think, and keeps it when the page closes", async () => {
  const id = write("The pot is empty", "s1");
  act(() => dismissNote(store, noteAt(id)));
  const why = () => noteAt(id).data.dismissedWhy;
  const ask = () => show(() => <WhyNot noteId={id} onWhy={(words) => explainDismissal(store, id, words)} onDone={() => undefined} />);
  const page = ask();
  const field = screen.getByRole("textbox", { name: "Another reason" });
  await userEvent.type(field, "It is");
  await new Promise((resolve) => setTimeout(resolve, 60));
  await userEvent.type(field, " meant to be");
  // He leaves the room in the middle of it.
  page.unmount();
  expect(why()).toBe("It is meant to be");
  act(() => void store.undo());
  expect(noteAt(id).data).toMatchObject({ state: "superseded", dismissedWhy: NO_REASON });

  await waitFor(() => expect(kept(whyName(id))).toBeNull());
  ask();
  await userEvent.type(screen.getByRole("textbox", { name: "Another reason" }), "It is a joke{Enter}");
  expect(why()).toBe("It is a joke");
  act(() => void store.undo());
  expect(why()).toBe(NO_REASON);
  // A page that is killed doesn't leave anything. The next one finds the words.
  keep(whyName(id), "It is a jo");
  explainUnfinished(store, PROJECT);
  expect(why()).toBe("It is a jo");
  // The words stay until the reason is safe on this device. A page killed before that finds them, and one step is enough.
  expect(kept(whyName(id))).toBe("It is a jo");
  explainUnfinished(store, PROJECT);
  await waitFor(() => expect(kept(whyName(id))).toBeNull());
  act(() => void store.undo());
  expect(why()).toBe(NO_REASON);

  // Half a reason typed, and then another one pressed. A page killed right then finds the one he pressed.
  ask();
  await userEvent.type(screen.getAllByRole("textbox", { name: "Another reason" }).at(-1)!, "It is a");
  let left: string | null = "";
  const stop = store.subscribe(() => (left = kept(whyName(id)) ?? left));
  await userEvent.click(screen.getAllByRole("button", { name: "Not true" }).at(-1)!);
  stop();
  expect(left).toBe("Not true");
  expect(why()).toBe("Not true");
  await waitFor(() => expect(kept(whyName(id))).toBeNull());
});

it("leaves Cmd+Z to the typing in every field that is not in the studio yet", async () => {
  const forget = registerCommands(undoCommands(store));
  store.change("Rename it", (tx) => tx.patch("scene", "s1", { title: "The door" }));
  show((each) => (
    <>
      <Screening projectFilm={each} onLeave={() => undefined} />
      <WhyNot noteId="n" onWhy={() => undefined} onDone={() => undefined} />
    </>
  ));
  act(() => film.player.pause());
  await userEvent.keyboard(" ");
  await waitFor(() => expect(film.player.getState().status).toBe("playing"));
  await userEvent.keyboard(" ");
  for (const name of ["In your own words", "Your first name", "Another reason"]) {
    const field = await screen.findByRole<HTMLTextAreaElement>("textbox", { name });
    // However long the machine takes over a letter, he didn't pause.
    vi.useFakeTimers({ toFake: ["performance"] });
    await userEvent.type(field, "Hm");
    vi.useRealTimers();
    await userEvent.keyboard(isMac ? "{Meta>}z{/Meta}" : "{Control>}z{/Control}");
    expect(field.value, name).toBe("");
    expect(store.get("scene", "s1")?.data.title, name).toBe("The door");
  }
  forget();
});

it("keeps the director's work out of a guest's reach during a screening, and gives his keys back after it", async () => {
  let finds = 0;
  const forget = registerCommands([...undoCommands(store), { id: "palette", title: "Find anything", group: "Studio", keys: "mod+k", run: () => (finds += 1) }]);
  const mod = isMac ? "Meta" : "Control";
  const keys = async (...pressed: string[]) => {
    for (const key of pressed) await userEvent.keyboard(`{${mod}>}${key}{/${mod}}`);
  };
  const title = () => store.get("scene", "s1")?.data.title;
  store.change("Rename it", (tx) => tx.patch("scene", "s1", { title: "The door" }));
  store.change("Rename it", (tx) => tx.patch("scene", "s2", { title: "The boat" }));
  // Something to do again, too.
  act(() => void store.undo());

  const page = show((each) => <Screening projectFilm={each} onLeave={() => undefined} />);
  await keys("z", "k");
  expect(title(), "with the film playing").toBe("The door");
  act(() => film.player.pause());
  await userEvent.keyboard(" ");
  await waitFor(() => expect(film.player.getState().status).toBe("playing"));
  await userEvent.keyboard(" ");
  await userEvent.click(await screen.findByRole("textbox", { name: "In your own words" }));
  await keys("z", "z", "k");
  expect(title(), "from an empty field").toBe("The door");
  await keys("{Shift>}z{/Shift}");
  expect(store.get("scene", "s2")?.data.title, "doing it again").toBe("The bike");
  expect(finds).toBe(0);

  page.unmount();
  await keys("z", "k");
  expect(title()).toBe("The tree");
  expect(finds).toBe(1);
  forget();
});

it("answers only to its own keys during a screening, whatever a guest presses", async () => {
  let captures = 0;
  const forget = registerCommands([{ id: "capture", title: "Capture an idea", group: "Studio", keys: "c", run: () => (captures += 1) }]);
  const id = write("Still mine", "s1");
  // The room is still there behind it, with its keys.
  show((each) => (
    <>
      <CutRoom projectId={PROJECT} />
      <Screening projectFilm={each} onLeave={() => undefined} />
    </>
  ));
  // It can't be reached any more, but it can be seen.
  await waitFor(() => expect(document.querySelector(".review-foot")?.textContent).toContain("Send 1 note"));
  act(() => film.player.pause());
  const mod = isMac ? "Meta" : "Control";
  await userEvent.keyboard(`cv{${mod}>}{Enter}{/${mod}}`);
  expect(captures).toBe(0);
  expect(noteAt(id).data.state).toBe("draft");
  expect(document.querySelector(".composer[data-open]")).toBeNull();
  await userEvent.keyboard(" ");
  // It is a short film, and may be over by the time this looks.
  await waitFor(() => expect(film.player.getState().status).not.toBe("paused"));
  forget();
});
