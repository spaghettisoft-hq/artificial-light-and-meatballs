import { File as OnDisk } from "node:buffer";
import { act, cleanup, createEvent, fireEvent, render, screen, waitFor } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { clearNote, hear, noteOn } from "../cards/keep";
import { standingOf, wishOf } from "../cards/note";
import { type DataOf, type Entity, newId } from "../protocol";
import { RequestError, type Store, StoreProvider } from "../store";
import { openFilm, PROJECT, settled } from "../test/film";
import { Casting } from "./casting";
import { PersonCard } from "./PersonCard";
import { versionsOf } from "./people";

let film: Awaited<ReturnType<typeof openFilm>>;
let store: Store;
let casting: Casting;
type Made = [kind: string, id: string, data: object, projectId?: string | null];

const drawn = (id: string): Made => ["asset", id, { sha256: id, name: id, mime: "image/png", bytes: 1, media: "image", rights: "cleared", origin: "generated", silentOnly: false, workspace: "studio", tags: [], derived: {} }, null];
const version = (assetId: string) => ({ assetId, description: `${assetId} hair.`, wardrobe: `${assetId} coat.` });
async function studio(made: Made[]): Promise<void> {
  await film.studio.write({ label: "Seed", ops: made.map(([kind, id, data, projectId = PROJECT]) => ({ op: "create", kind, id, projectId, data: { ...data } })) });
  await vi.waitFor(() => expect(made.every(([kind, id]) => store.get(kind as Entity["kind"], id))).toBe(true));
}
const dana = () => store.get("character", "dana")!;
const asked = () => [...film.studio.entities.values()].flatMap((one) => (one.kind === "job" && one.data.type === "mockup" ? [one.data.input] : []));
const png = (name = "photo.png", bytes = name) => new File([bytes], name, { type: "image/png" });
const show = () => render(<StoreProvider store={store}><PersonCard person={dana()} casting={casting} isMaking={false} isBefore={false} swipe={undefined} onDone={() => undefined} box={{ current: null }} ref={{ current: null }} /></StoreProvider>);
const field = () => screen.getByRole<HTMLTextAreaElement>("textbox", { name: "What should change about Dana" });
const pictures = () => screen.queryAllByRole("img", { name: /^Picture \d$/ }).length;
/** Whether the card took it. */
function paste(target: Element, files: File[], text = ""): boolean {
  const event = createEvent.paste(target, { clipboardData: { files, types: ["Files"], getData: () => text } });
  fireEvent(target, event);
  return event.defaultPrevented;
}
const say = (text: string) => act(() => void hear("dana", { id: newId(), text, from: Date.now(), to: Date.now() + 1 }));
async function answer(reply: string): Promise<void> {
  const job = await vi.waitFor(() => {
    const found = [...film.studio.entities.values()].find((one) => one.kind === "job" && one.data.type === "crew" && one.data.status === "queued");
    if (!found) throw new Error("Nobody asked.");
    return found;
  });
  await film.studio.write({ label: "Work", ops: [{ op: "patch", id: job.id, baseRev: job.rev, patch: { status: "succeeded", result: { reply, changeIds: [], places: [] } } }] });
  await waitFor(() => expect(standingOf(noteOn("dana")).waiting).toEqual([]));
}
/** The studio has all of them. */
const arrived = () => waitFor(() => expect(noteOn("dana").pictures?.every(({ assetId }) => assetId)).toBe(true));

beforeEach(async () => {
  localStorage.clear();
  film = await openFilm([{ id: "s1", title: "The couch", action: "Dana waves.", beats: [] }]);
  store = film.store;
  const person: DataOf<"character"> = { name: "Dana", description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional", stage: "mockup", role: "main", mockups: ["d1", "d2", "d3"].map(version) };
  await studio([...["d1", "d2", "d3"].map(drawn), ["character", "dana", person, null]]);
  store.change("Cast", (tx) => tx.patch("project", PROJECT, { casting: [{ role: "Dana", characterId: "dana" }] }));
  await settled(store);
  casting = new Casting(store, PROJECT);
});
afterEach(() => {
  cleanup();
  casting.dispose();
  clearNote("dana");
  store.close();
});

it("takes a pasted picture anywhere on the card, shows it before it is sent, and leaves pasted text alone", async () => {
  show();
  const steps = store.steps.length;
  vi.spyOn(store.api, "upload").mockImplementationOnce(() => new Promise(() => undefined));
  expect(paste(document.body, [png("one.png")])).toBe(true);
  await waitFor(() => expect(pictures()).toBe(1));
  expect(noteOn("dana").pictures?.[0]?.assetId).toBeUndefined();
  // With words in the clipboard he means those, unless they are only what the file is called.
  await userEvent.click(field());
  expect(paste(field(), [png("table.png")], "Row 1\tRow 2")).toBe(false);
  expect(paste(field(), [png("two.png")], "two.png")).toBe(true);
  expect(paste(field(), [], "just text")).toBe(false);
  // A picture from the web comes with no plain text.
  expect(paste(field(), [png("three.png")])).toBe(true);
  await waitFor(() => expect(pictures()).toBe(3));
  // There is no room for a fourth.
  paste(document.body, [png("four.png")]);
  expect(noteOn("dana").pictures).toHaveLength(3);
  await waitFor(() => expect(noteOn("dana").pictures?.filter(({ assetId }) => assetId)).toHaveLength(2));
  const asset = store.get("asset", noteOn("dana").pictures?.[1]?.assetId);
  expect(asset?.data).toMatchObject({ origin: "upload", photoOfPerson: true });
  // Cmd+Z is about what he did in the film.
  expect(store.steps).toHaveLength(steps);
});

it("takes one he drops on the card or chooses, and one press takes it off", async () => {
  const { container } = show();
  const card = container.querySelector("article")!;
  const dataTransfer = { files: [png("dropped.png")], types: ["Files"], getData: () => "" };
  fireEvent.dragEnter(card, { dataTransfer });
  expect(card.hasAttribute("data-over")).toBe(true);
  fireEvent.drop(card, { dataTransfer });
  await waitFor(() => expect(pictures()).toBe(1));
  expect(screen.getByRole("button", { name: "Add a picture" })).toBeTruthy();
  await userEvent.upload(container.querySelector<HTMLInputElement>("input[type=file]")!, png("chosen.png"));
  await waitFor(() => expect(pictures()).toBe(2));
  const [, chosen] = noteOn("dana").pictures ?? [];
  await userEvent.click(screen.getByRole("button", { name: "Take off picture 1" }));
  expect(noteOn("dana").pictures?.map(({ id }) => id)).toEqual([chosen?.id]);
});

it("takes back the last thing he did, a picture or a sentence", async () => {
  say("Older.");
  await answer("picture\npicture: She is older.");
  show();
  paste(document.body, [png()]);
  await arrived();
  expect(casting.lastDone).toMatchObject({ is: "said", id: "dana" });
  await act(async () => void (await casting.takeBack("dana")));
  expect([pictures(), noteOn("dana").heard.length]).toEqual([0, 1]);
  await act(async () => void (await casting.takeBack("dana")));
  expect(noteOn("dana").heard).toEqual([]);
});

it("goes on sending a picture after a reload", async () => {
  show();
  vi.spyOn(store.api, "upload").mockImplementation(() => new Promise(() => undefined));
  // The page's own kind of file can't be kept on a disk here.
  paste(document.body, [new OnDisk(["photo"], "photo.png", { type: "image/png" }) as unknown as File]);
  await waitFor(() => expect(pictures()).toBe(1));
  await vi.waitFor(() => expect(store.uploads.incoming()[0]?.phase).toBe("sending"));
  cleanup();
  casting.dispose();
  store.close();
  store = await film.reload();
  await vi.waitFor(() => expect(store.hasProject(PROJECT)).toBe(true));
  casting = new Casting(store, PROJECT);
  show();
  expect(pictures()).toBe(1);
  await arrived();
});

it("draws three fresh ones from a picture without a word, once the studio has it, and remembers who it is", async () => {
  const send = vi.spyOn(store.api, "upload");
  let go = () => {};
  const { upload } = Object.getPrototypeOf(store.api) as typeof store.api;
  send.mockImplementationOnce(async (...all) => {
    await new Promise<void>((done) => (go = done));
    return upload.apply(store.api, all);
  });
  show();
  casting.pick("dana", "d2");
  paste(document.body, [png()]);
  expect(standingOf(noteOn("dana"))).toEqual({ waiting: [], isPicture: true, isUnclear: false });
  casting.leave("dana", "lit");
  await vi.waitFor(() => expect(send).toHaveBeenCalled());
  await new Promise((done) => setTimeout(done, 50));
  expect(asked()).toEqual([]);
  go();
  await waitFor(() => expect(asked()).toHaveLength(1));
  const [input] = asked();
  const assetId = dana().data.referenceAssetIds[0]!;
  expect(input).toMatchObject({ characterId: "dana", count: 3, versions: [{ description: "d2 hair.", wardrobe: "d2 coat." }], note: { sentences: [], pictures: [{ assetId }] } });
  expect(input).not.toHaveProperty("over");
  // One step back, and he has it on the card again.
  casting.unmake();
  await vi.waitFor(() => expect(dana().data.referenceAssetIds).toEqual([]));
  expect([noteOn("dana").pictures?.map((one) => one.assetId), casting.upOf(dana())?.assetId]).toEqual([[assetId], "d2"]);
  expect(versionsOf(dana())).toHaveLength(3);
});

it("takes only the one thing he names from a picture, over the version he looks at", async () => {
  show();
  casting.pick("dana", "d3");
  // He says it first, and then puts the picture there.
  say("I want a jacket like this.");
  await answer("picture\npicture: She wears the jacket from the picture.\nlike: the jacket");
  expect(screen.getByText(/^Which picture\?/)).toBeTruthy();
  paste(document.body, [png()]);
  await arrived();
  // Another picture of it instead is still about the jacket.
  await userEvent.click(screen.getByRole("button", { name: "Take off picture 1" }));
  paste(document.body, [png("better.png")]);
  await arrived();
  casting.leave("dana", "lit");
  await waitFor(() => expect(asked()).toHaveLength(1));
  expect(asked()[0]).toMatchObject({ count: 1, over: "d3", note: { pictures: [{ assetId: expect.any(String), what: "the jacket" }] } });
  expect(dana().data.referenceAssetIds).toEqual([]);
});

it("asks which picture, says that it gets none from the web, and is clear once there is one", async () => {
  show();
  say("More like this.");
  await answer("picture\nlike: them");
  expect(screen.getByText(/^Which picture\?/)).toBeTruthy();
  say("Just download a couple of pictures of her.");
  await answer("fetch, picture\nlike: them");
  expect(screen.getByText(/can’t get pictures from the web/)).toBeTruthy();
  casting.leave("dana", "lit");
  expect(noteOn("dana")).toMatchObject({ isBack: true });
  paste(document.body, [png()]);
  await waitFor(() => expect(screen.queryByText(/from the web/)).toBeNull());
  expect(standingOf(noteOn("dana")).isUnclear).toBe(false);
});

it("does the rest of what he asks for, and has nothing to undo beside what it can't do", async () => {
  show();
  say("Make her older and download a couple of pictures of her.");
  await answer("picture, fetch\npicture: She is older.");
  expect(screen.getByText(/can’t get pictures from the web/)).toBeTruthy();
  expect(screen.queryByRole("button", { name: "Undo" })).toBeNull();
  expect(standingOf(noteOn("dana"))).toMatchObject({ isPicture: true, isUnclear: false });
});

it("says so when a picture can't be used, and draws nothing as if it had not been there", async () => {
  show();
  vi.spyOn(store.api, "upload").mockImplementation(() => Promise.reject(new RequestError(415, "ALM can’t read that kind of picture.")));
  paste(document.body, [png()]);
  casting.leave("dana", "lit");
  await waitFor(() => expect(screen.getByText(/Your picture couldn’t be used\. ALM can’t read/)).toBeTruthy());
  expect([noteOn("dana").left, asked()]).toEqual([undefined, []]);
});

it("keeps who it is and what he wants from another picture apart", async () => {
  show();
  const meant = () => wishOf(noteOn("dana")).pictures?.map(({ what }) => what);
  paste(document.body, [png("jacket.png")]);
  await arrived();
  say("A jacket like this.");
  await answer("picture\npicture: She wears the jacket.\nlike: the jacket");
  // The same one again, or another side of it, a little later.
  paste(document.body, [png("back.png")]);
  await arrived();
  expect(meant()).toEqual(["the jacket", "the jacket"]);
  say("No, this is her.");
  await answer("picture\nlike: them");
  expect(meant()).toEqual(["the jacket", undefined]);
  paste(document.body, [png("hat.png")]);
  await arrived();
  say("And this hat.");
  await answer("picture\npicture: She wears the hat.\nlike: the hat");
  expect(meant()).toEqual(["the jacket", undefined, "the hat"]);
  say("The first one is her too.");
  await answer("picture\nlike 1: them");
  expect(meant()).toEqual([undefined, undefined, "the hat"]);
});

it("keeps the face he said yes to in front of a photo he puts there later", async () => {
  await film.studio.write({ label: "Go", ops: [{ op: "patch", id: "dana", baseRev: dana().rev, patch: { stage: "approved", referenceAssetIds: ["d2"], sheet: [{ id: "f", place: "front", assetId: "d2", candidateIds: [] }] } }] });
  await vi.waitFor(() => expect(dana().data.stage).toBe("approved"));
  show();
  paste(document.body, [png()]);
  await arrived();
  casting.leave("dana", "lit");
  await waitFor(() => expect(asked()).toHaveLength(1));
  expect(asked()[0]).toMatchObject({ count: 3, versions: [{ description: "d2 hair.", wardrobe: "d2 coat." }] });
  // The cast and a paid picture show the first one, and that is never the photo.
  expect(dana().data.referenceAssetIds).toEqual(["d2", expect.any(String)]);
});

it("shows nothing as being drawn beside somebody who has one picture", async () => {
  await film.studio.write({ label: "Go", ops: [{ op: "patch", id: "dana", baseRev: dana().rev, patch: { stage: "approved", mockups: [version("d2")], sheet: [{ id: "f", place: "front", assetId: "d2", candidateIds: [] }] } }] });
  await vi.waitFor(() => expect(dana().data.stage).toBe("approved"));
  show();
  expect(screen.queryByText("Being drawn")).toBeNull();
  cleanup();
  // Nor beside an extra who never had one.
  await film.studio.write({ label: "Extra", ops: [{ op: "patch", id: "dana", baseRev: dana().rev, patch: { stage: "extra", mockups: [], sheet: [] } }] });
  await vi.waitFor(() => expect(dana().data.stage).toBe("extra"));
  show();
  expect(screen.queryByText("Being drawn")).toBeNull();
});
