// A character's sheet as he uses it.
import { cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import { speaker } from "../media";
import { type DataOf, newId } from "../protocol";
import { go } from "../shell/router";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import Cast from "./Cast";

type Character = DataOf<"character">;
const OWNER = { type: "owner", name: "Director" } as const;
const person: Character = { name: "Margo", description: "Keeps a lighthouse", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: ["p1", "p2", "p3"], likeness: "fictional" };

let store: Store;
let studio: FakeStudio;
const margo = () => store.get("character", "margo")?.data as Character;
const filled = () => (margo().sheet ?? []).map(({ place, feeling, assetId, candidateIds }) => [feeling ?? place, assetId, candidateIds]);
// jsdom doesn't open a popover, so what is in one counts as hidden.
const button = (name: string | RegExp) => screen.findByRole("button", { name, hidden: true });
const field = (name: string) => screen.findByRole<HTMLTextAreaElement>("textbox", { name, hidden: true });
const patch = async (change: Partial<Character>) => {
  await studio.write({ label: "Seed", ops: [{ op: "patch", id: "margo", baseRev: studio.entities.get("margo")?.rev ?? 0, patch: change }] }, OWNER);
  await waitFor(() => expect(margo()).toMatchObject(change));
};
const show = () =>
  render(
    <StoreProvider store={store}>
      <Cast />
    </StoreProvider>,
  );

beforeEach(async () => {
  localStorage.clear();
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  HTMLElement.prototype.scrollIntoView ??= () => undefined;
  studio = new FakeStudio();
  for (const [id, name] of [["p1", "Margo one.png"], ["p2", "Margo side.png"], ["p3", "Margo angry.png"]] as const) studio.addMedia(name, "image/png", id, { id, sha256: id, projectId: null });
  await studio.write({ label: "Seed", ops: [{ op: "create", kind: "character", id: "margo", projectId: null, data: person }] });
  store = await Store.open({ database: `sheet-page-${newId()}`, api: new Api(studio.fetch), pauseMs: 20 });
  store.start();
  await waitFor(() => expect(store.get("character", "margo") && store.get("asset", "p3")).toBeTruthy());
  go("/cast/margo");
});

afterEach(() => {
  cleanup();
  store.close();
  vi.restoreAllMocks();
  go("/");
});

it("opens somebody from before the sheet as they were, and asks for the front view first", async () => {
  show();
  expect(await screen.findByText(/Is this Margo from the front/)).toBeDefined();
  expect(document.querySelector(".turnaround img")?.getAttribute("src")).toBe("/media/p1");
  await new Promise((resolve) => setTimeout(resolve, 60));
  expect(margo()).toEqual(person);
  expect(store.waitingCount).toBe(0);

  await userEvent.click(await button("This is the front view"));
  expect(filled()).toEqual([["front", "p1", []]]);
  expect(screen.getAllByRole("button", { name: /^Add (Three-quarter|Side|Back)$/ })).toHaveLength(3);
});

it("puts a picture in place with two presses, keeps the old one behind it, and undo brings it back", async () => {
  await patch({ sheet: [{ id: "f", place: "front", assetId: "p1", candidateIds: [] }] });
  show();
  await userEvent.click(await button("Place Margo side.png"));
  // The place it probably goes is marked, and every other one is open too.
  expect(document.querySelector("[data-guess] figcaption")?.textContent).toBe("Side");
  await userEvent.click(await button("Put it in Front"));
  expect(filled()).toEqual([["front", "p2", ["p1"]]]);
  store.undo();
  expect(filled()).toEqual([["front", "p1", []]]);
});

it("goes from the pile to the place and back with the keyboard, and Escape puts it down", async () => {
  show();
  (await button("Place Margo side.png")).focus();
  await userEvent.keyboard("{Enter}");
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Put it in Side");
  await userEvent.keyboard("{Enter}");
  expect(filled()).toEqual([["side", "p2", []]]);
  expect(document.activeElement?.getAttribute("aria-label")).toBe("Place Margo one.png");
  await userEvent.keyboard("{Enter}");
  expect(screen.getByText("Now choose where it goes")).toBeDefined();
});

it("changes nothing when he lets go of a picture beside its place", async () => {
  show();
  const pile = await screen.findByRole("region", { name: "Pictures to place" });
  const carried = JSON.stringify({ kind: "asset", ids: ["p2"] });
  fireEvent.drop(pile, { dataTransfer: { types: ["application/x-alm"], files: [], getData: () => carried } });
  expect(store.waitingCount).toBe(0);
  expect(margo()).toEqual(person);
});

it("puts every picture where it probably goes in one step", async () => {
  show();
  await userEvent.click(await button("Place these 2"));
  expect(filled()).toEqual([["side", "p2", []], ["angry", "p3", []]]);
  store.undo();
  expect(margo().sheet ?? []).toEqual([]);
});

it("never offers a photo of a real person, and takes one off that is marked later", async () => {
  await patch({ sheet: [{ id: "f", place: "front", assetId: "p1", candidateIds: ["p2"] }] });
  show();
  await userEvent.click(await button("Look at Front"));
  await userEvent.click(await button("More for Margo one.png"));
  await userEvent.click(await screen.findByRole("menuitemcheckbox", { name: "A photo of a real person", hidden: true }));
  expect(store.get("asset", "p1")?.data.photoOfPerson).toBe(true);
  expect(filled()).toEqual([["front", undefined, ["p1", "p2"]]]);
  // The other one can be used, and the photo is only there to compare with.
  await userEvent.click(await button("Look at Margo one.png"));
  expect(await screen.findByText("A photo, to compare with")).toBeDefined();
  expect(filled()[0]?.[1]).toBeUndefined();
  store.undo();
  expect(filled()).toEqual([["front", "p1", ["p2"]]]);
  expect(store.get("asset", "p1")?.data.photoOfPerson).toBeUndefined();
});

it("says why a photo of a real person only waits", async () => {
  await studio.write({ label: "Mark", ops: [{ op: "patch", id: "p2", baseRev: 1, patch: { photoOfPerson: true } }] }, OWNER);
  await waitFor(() => expect(store.get("asset", "p2")?.data.photoOfPerson).toBe(true));
  const say = vi.spyOn(store, "say");
  show();
  await userEvent.click(await button("Place Margo side.png"));
  await userEvent.click(await button("Put it in Side"));
  expect(filled()).toEqual([["side", undefined, ["p2"]]]);
  expect(say).toHaveBeenCalledWith(expect.stringMatching(/^That is a photo of a real person/));
  expect(screen.getByText("Only a photo")).toBeDefined();
});

it("shows a photo that was marked elsewhere as approved no longer", async () => {
  await patch({ sheet: [{ id: "f", place: "front", assetId: "p1", candidateIds: [] }] });
  await studio.write({ label: "Mark", ops: [{ op: "patch", id: "p1", baseRev: 1, patch: { photoOfPerson: true } }] }, OWNER);
  show();
  expect(await screen.findByText("Only a photo")).toBeDefined();
});

it("asks for the front view as long as there is none, also when other places are filled", async () => {
  await patch({ sheet: [{ id: "s", place: "side", assetId: "p2", candidateIds: [] }] });
  show();
  expect(await screen.findByText(/Which picture shows Margo from the front/)).toBeDefined();
  expect(await button("Choose one")).toBeDefined();
  await patch({ sheet: [{ id: "s", place: "side", assetId: "p2", candidateIds: [] }, { id: "f", place: "front", assetId: "p1", candidateIds: [] }] });
  await waitFor(() => expect(screen.queryByText(/Which picture shows/)).toBeNull());
});

it("puts a file he drops on a place in that place", async () => {
  await patch({ sheet: [{ id: "f", place: "front", assetId: "p1", candidateIds: [] }] });
  show();
  const back = (await button("Add Back")).closest("figure") as HTMLElement;
  const files = [new File(["from outside"], "IMG 1.png", { type: "image/png" })];
  fireEvent.drop(back, { dataTransfer: { types: ["Files"], files, getData: () => "" } });
  await waitFor(() => expect(filled().map(([where]) => where)).toEqual(["front", "back"]));
  const id = filled()[1]?.[1] as string;
  expect(store.get("asset", id)?.data.name).toBe("IMG 1.png");
  expect(margo().referenceAssetIds).toContain(id);
});

it("shows a clip as its poster, never as a video file", async () => {
  studio.addMedia("walk.mp4", "video/mp4", "x", { id: "walk", sha256: "walk", projectId: null });
  await studio.write({ label: "Copies", ops: [{ op: "patch", id: "walk", baseRev: 1, patch: { derived: { poster: "walk-poster", proxy: "walk-proxy" } } }] });
  await patch({ referenceAssetIds: ["walk"], sheet: [{ id: "c", place: "clip", assetId: "walk", candidateIds: [] }] });
  show();
  const clip = await button("Look at How they move");
  expect(clip.querySelector("img")?.getAttribute("src")).toBe("/media/walk-poster");
  for (const picture of document.querySelectorAll("img")) expect(picture.getAttribute("src")).not.toContain("proxy");
});

it("keeps every letter through a crash, in lists and outfits too", async () => {
  const outfit = { id: "robe", name: "Bathrobe", words: "" };
  await patch({ outfits: [outfit], sayAs: [{ word: "Skerryvore", as: "" }], productionVoice: { provider: "higgsfield", voiceId: "v", model: "m", params: {}, direction: "" } });
  const page = show();
  // Nothing loses focus by itself. The page is gone in the middle of a word each time.
  const type = (label: string, text: string) => field(label).then((element) => fireEvent.input(element, { target: { value: text } }));
  await type("What Bathrobe is", "Blue, and a belt that isn’t hi");
  await type("Add a catchphrase", "It’s autom");
  await type("How Skerryvore sounds", "skerry-VO");
  await type("Direction for the voice", "Tired, am");
  await type("Backstory", "Third Flint to ke");
  page.unmount();
  show();
  // What belongs somewhere is there. A new one that was half written waits in its field.
  await waitFor(() => expect(margo().outfits?.[0]?.words).toBe("Blue, and a belt that isn’t hi"));
  expect(margo().sayAs).toEqual([{ word: "Skerryvore", as: "skerry-VO" }]);
  expect(margo().productionVoice?.direction).toBe("Tired, am");
  expect(margo().backstory).toBe("Third Flint to ke");
  expect((await field("Add a catchphrase")).value).toBe("It’s autom");
  expect(margo().catchphrases).toBeUndefined();
});

it("adds catchphrases with Return, one after the other", async () => {
  show();
  await userEvent.type(await field("Add a catchphrase"), "That’s not fog.{Enter}Mind the third step.{Enter}");
  expect(margo().catchphrases).toEqual(["That’s not fog.", "Mind the third step."]);
});

it("takes over a suggestion in one step, without moving his caret", async () => {
  const proposals = [
    { id: "a", field: "backstory", text: "Third to keep the light.", author: { type: "agent", name: "The writers" } },
    { id: "b", field: "catchphrases", text: "That’s not fog.", author: { type: "agent", name: "The writers" } },
  ] as const;
  await patch({ proposals: [...proposals], mood: "Dry" });
  show();
  const mood = await field("Mood");
  mood.focus();
  mood.setSelectionRange(1, 1);
  const about = within((await screen.findByText("Third to keep the light.")).closest("aside") as HTMLElement);
  // An agent can write while he types, and accepting is a press with the mouse, which keeps focus where it was.
  fireEvent.click(about.getByRole("button", { name: "Use this" }));
  expect(margo()).toMatchObject({ backstory: "Third to keep the light.", proposals: [proposals[1]] });
  expect([document.activeElement, mood.selectionStart]).toEqual([mood, 1]);
  store.undo();
  expect(margo().backstory ?? "").toBe("");
  expect(margo().proposals).toEqual(proposals);
  fireEvent.click(within((await screen.findByText("That’s not fog.")).closest("aside") as HTMLElement).getByRole("button", { name: "Use this" }));
  expect(margo().catchphrases).toEqual(["That’s not fog."]);
});

it("makes the rough voice say the line once, plays it, and spends nothing on the other", async () => {
  await patch({ catchphrases: ["It’s automatic."], voice: { engine: "scratch", voiceId: "bf_emma", speed: 1 } });
  const play = vi.spyOn(speaker, "play").mockImplementation(() => undefined);
  const started: unknown[] = [];
  const start = store.startJob.bind(store);
  vi.spyOn(store, "startJob").mockImplementation((job) => {
    started.push([job.type, job.projectId, job.input]);
    return start(job);
  });
  show();
  await userEvent.click(await button("Hear Margo in rough cuts"));
  await userEvent.click(await button("Making it now"));
  expect(started).toEqual([["voice", null, { text: "It’s automatic.", voice: { engine: "scratch", voiceId: "bf_emma", speed: 1 } }]]);
  studio.addMedia("said.wav", "audio/wav", "said", { id: "said", sha256: "said", projectId: null });
  const job = store.list("job").at(-1);
  await studio.write({ label: "Said", ops: [{ op: "patch", id: job?.id ?? "", baseRev: job?.rev ?? 0, patch: { status: "succeeded", result: { assetId: "said" } } }] });
  await waitFor(() => expect(play).toHaveBeenCalledWith("said", "/media/said"));

  await userEvent.click(await button("Pick a voice when it is time for the real thing"));
  const search = await field("Find a voice");
  fireEvent.change(search, { target: { value: "ainsley" } });
  fireEvent.keyDown(search, { key: "Enter" });
  expect(margo().productionVoice).toMatchObject({ provider: "higgsfield", params: { variant: "elevenlabs" } });
  expect(margo().voice?.voiceId).toBe("bf_emma");
  expect(started).toHaveLength(1);
});

it("keeps a paid voice for the film when somebody gets a rough one", async () => {
  await patch({ voice: { engine: "elevenlabs", voiceId: "731b4ffe-e95e-59f4-8c00-81608936091f", speed: 1 } });
  show();
  expect(await button(/Ainsley/)).toBeDefined();
  await userEvent.click(await button("Pick one for rough cuts too"));
  await userEvent.click(await screen.findByRole("option", { name: /Emma/, hidden: true }));
  expect(margo().voice?.voiceId).toBe("bf_emma");
  expect(margo().productionVoice?.voiceId).toBe("731b4ffe-e95e-59f4-8c00-81608936091f");
});

const VOICE = "731b4ffe-e95e-59f4-8c00-81608936091f";
const film = { provider: "higgsfield", voiceId: VOICE, model: "text2speech_v2", params: {}, direction: "" };
const project = (title: string) => ({ type: "commercial", title, stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false });
const beat = (line: string) => ({ sceneId: "s", order: "a0", speaker: "Margo", line, action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] });
/** Two films with a Margo in them. */
async function addFilms(): Promise<void> {
  await studio.write({
    label: "Films",
    ops: [
      { op: "create", kind: "project", id: "ours", projectId: null, data: project("ours") },
      { op: "create", kind: "project", id: "bank", projectId: null, data: project("bank") },
      { op: "create", kind: "beat", id: "ours-beat", projectId: "ours", data: beat("Mind the step.") },
      { op: "create", kind: "beat", id: "bank-beat", projectId: "bank", data: beat("The merger is on Friday.") },
    ],
  });
  await waitFor(() => expect(store.list("beat")).toHaveLength(2));
}
/** A line that was recorded for money, in the voice she has in the film. */
async function record(id: string, projectId: "ours" | "bank", line: string, voiceId = VOICE): Promise<void> {
  studio.addMedia(`${id}.mp3`, "audio/mpeg", id, { id, sha256: id, projectId });
  const input = { quoteId: "q", beatId: `${projectId}-beat`, line, recipe: { params: { voice_id: voiceId } } };
  await studio.write({ label: "Record", ops: [{ op: "create", kind: "job", id: `job-${id}`, projectId, data: { type: "generate", input, status: "succeeded", attempt: 1, result: { assetId: id } } }] });
  await waitFor(() => expect(store.get("job", `job-${id}`)).toBeDefined());
}

it("has both voices say a line of hers that was recorded, the catchphrase before any other", async () => {
  const toggle = vi.spyOn(speaker, "toggle").mockImplementation(() => undefined);
  await addFilms();
  await patch({ catchphrases: ["It’s automatic."], productionVoice: film });
  show();
  expect(await screen.findByText(/Heard here once a line of theirs is recorded/)).toBeDefined();
  expect(screen.getByText("Both say “It’s automatic.”")).toBeDefined();

  await record("other", "ours", "It’s automatic.", "somebody else");
  await record("step", "ours", "Mind the step.");
  await userEvent.click(await button("Hear Margo in the film"));
  expect(toggle).toHaveBeenLastCalledWith("step", "/media/step");
  expect(screen.getByText("Both say “Mind the step.”")).toBeDefined();

  await record("phrase", "ours", "It’s automatic.");
  await screen.findByText("Both say “It’s automatic.”");
  await userEvent.click(await button("Hear Margo in the film"));
  expect(toggle).toHaveBeenLastCalledWith("phrase", "/media/phrase");
});

it("plays a sound that was added before, and lets him take it out", async () => {
  studio.addMedia("Her on the phone.wav", "audio/wav", "phone", { id: "phone", sha256: "phone", projectId: null });
  await patch({ referenceAssetIds: ["p1", "phone"] });
  const toggle = vi.spyOn(speaker, "toggle").mockImplementation(() => undefined);
  show();
  await userEvent.click(await button("Hear Her on the phone.wav"));
  expect(toggle).toHaveBeenCalledWith("phone", "/media/phone");
  expect(screen.getByText("One picture to place")).toBeDefined();
  await userEvent.click(await button("More for Her on the phone.wav"));
  await userEvent.click(await screen.findByRole("menuitem", { name: "Take it out", hidden: true }));
  expect(margo().referenceAssetIds).toEqual(["p1"]);
  store.undo();
  expect(margo().referenceAssetIds).toEqual(["p1", "phone"]);
});

/** What was asked of ALM, without anybody doing it. */
function asked() {
  const all: [string, unknown, unknown][] = [];
  vi.spyOn(store, "startJob").mockImplementation((job) => {
    all.push([job.type, job.projectId, job.input]);
    return Promise.resolve();
  });
  return all;
}

it("lets him choose somebody new from their versions, and makes the rest from that one", async () => {
  await patch({ stage: "mockup", description: "", mockups: [{ assetId: "p1", description: "Tall, gray braid", wardrobe: "A cardigan" }, { assetId: "p2", description: "Short, red glasses", wardrobe: "A vest" }] });
  const jobs = asked();
  show();
  expect(await button("Look at version 1")).toBeDefined();
  // Nothing of a sheet is there before there is somebody to make it of.
  expect(screen.queryByRole("region", { name: "Faces" })).toBeNull();
  await userEvent.click((await screen.findAllByRole("button", { name: "This is them" }))[1] as HTMLElement);
  // The words come with the picture, so they are never about two people.
  expect(margo()).toMatchObject({ stage: "approved", description: "Short, red glasses", wardrobe: "A vest" });
  expect(filled()).toEqual([["front", "p2", []]]);
  // Cast and Production show the first one.
  expect(margo().referenceAssetIds[0]).toBe("p2");
  await waitFor(() => expect(jobs).toEqual([["develop", null, { characterId: "margo" }]]));
  store.undo();
  expect(margo()).toMatchObject({ stage: "mockup", description: "" });
});

it("draws a picture again from what he says about it", async () => {
  await patch({ sheet: [{ id: "f", place: "front", assetId: "p1", candidateIds: [] }, { id: "s", place: "side", candidateIds: ["p2"] }] });
  const jobs = asked();
  show();
  await userEvent.click(await button("Look at Side"));
  const said = await field("What is off about Side");
  fireEvent.input(said, { target: { value: "Shorter hair" } });
  await userEvent.click(await button("Draw it again"));
  await waitFor(() => expect(jobs).toHaveLength(1));
  expect(jobs[0]).toEqual(["develop", null, { characterId: "margo", only: { place: "side", over: "p2", note: { sentences: [{ text: "Shorter hair", marks: [] }], marks: [] } } }]);
});

it("says yes to every new picture at once, and leaves alone what he approved and what is a photo", async () => {
  await studio.write({ label: "Mark", ops: [{ op: "patch", id: "p3", baseRev: 1, patch: { photoOfPerson: true } }] }, OWNER);
  await patch({ sheet: [{ id: "f", place: "front", assetId: "p1", candidateIds: ["p2"] }, { id: "s", place: "side", candidateIds: ["p2", "p1"] }, { id: "a", place: "face", feeling: "angry", candidateIds: ["p3"] }] });
  show();
  expect(await screen.findByText("One new picture. Press one to say what’s off.")).toBeDefined();
  await userEvent.click(await button("Approve it"));
  expect(filled()).toEqual([["front", "p1", ["p2"]], ["side", "p2", ["p1"]], ["angry", undefined, ["p3"]]]);
  store.undo();
  expect(filled()[1]).toEqual(["side", undefined, ["p2", "p1"]]);
});

it("shows what is on its way while ALM makes the rest", async () => {
  await patch({ sheet: [{ id: "f", place: "front", assetId: "p1", candidateIds: [] }] });
  show();
  expect(await button("Make Margo whole")).toBeDefined();
  await studio.write({ label: "Work", ops: [{ op: "create", kind: "job", id: "w", projectId: null, data: { type: "develop", input: { characterId: "margo" }, status: "running", attempt: 1, progress: { message: "Drawing the side" } } }] });
  expect(await screen.findByText("Drawing the side")).toBeDefined();
  expect(document.querySelectorAll("[data-coming]").length).toBe(11);
  expect(screen.queryByRole("button", { name: "Make Margo whole" })).toBeNull();
});

it("draws only the front of another look first, and keeps the pictures of one look out of the other", async () => {
  await studio.write({ label: "Look", ops: [{ op: "create", kind: "job", id: "w", projectId: null, data: { type: "develop", input: { characterId: "margo", lookId: "paper" }, status: "running", attempt: 1, progress: { message: "Drawing the front" } } }] });
  await patch({ referenceAssetIds: ["p1"], sheet: [{ id: "f", place: "front", assetId: "p1", candidateIds: [] }], looks: [{ id: "paper", name: "Paper", productId: "radio", sheet: [] }] });
  show();
  await userEvent.click(await screen.findByText("Paper"));
  expect(await screen.findByText("Drawing the front")).toBeDefined();
  expect(document.querySelectorAll("[data-coming]").length).toBe(1);
  expect(screen.queryByRole("region", { name: "Pictures to place" })).toBeNull();
  expect(screen.queryByText(/from the front\?/)).toBeNull();
});

it("says when a picture he asked for didn't come, and asks again or lets it be", async () => {
  await patch({ sheet: [{ id: "f", place: "front", assetId: "p1", candidateIds: [] }] });
  const jobs = asked();
  const input = { characterId: "margo", only: { place: "side" } };
  await studio.write({ label: "Work", ops: [{ op: "create", kind: "job", id: "w", projectId: null, data: { type: "develop", input: { ...input, settings: { drawingsAtOnce: 2 } }, status: "failed", attempt: 1, error: "Nothing was drawn." } }] });
  show();
  expect((await screen.findByRole("alert")).textContent).toBe("Nothing was drawn.");
  await userEvent.click(await button("Try again"));
  await waitFor(() => expect(jobs).toEqual([["develop", null, input]]));
  cleanup();
  show();
  await userEvent.click(await button("Leave it"));
  expect(screen.queryByRole("alert")).toBeNull();
});

it("stays in the same field while what he writes gets long", async () => {
  await patch({ description: "a".repeat(189) });
  show();
  const words = await field("Who they are");
  await userEvent.click(words);
  await userEvent.type(words, "bcd");
  expect(document.activeElement).toBe(words);
  expect(margo().description).toBe(`${"a".repeat(189)}bcd`);
  expect(await button("More")).toBeDefined();
});

it("has a place for each version that is still to come, and none for those that are here", async () => {
  await patch({ stage: "mockup", mockups: [{ assetId: "p1", description: "", wardrobe: "" }] });
  await studio.write({ label: "Work", ops: [{ op: "create", kind: "job", id: "p1-later", projectId: null, data: { type: "mockup", input: { characterId: "margo", count: 3 }, status: "running", attempt: 1 } }] });
  show();
  expect(await screen.findAllByText("On its way")).toHaveLength(3);
  await patch({ mockups: ["p1", "p2"].map((assetId) => ({ assetId, description: "", wardrobe: "" })) });
  await waitFor(() => expect(screen.getAllByText("On its way")).toHaveLength(2));
  // Another one he asked for later was quicker, and takes nobody's place.
  await studio.write({ label: "Work", ops: [{ op: "create", kind: "job", id: "p2-later", projectId: null, data: { type: "mockup", input: { characterId: "margo", count: 1, over: "p1" }, status: "succeeded", attempt: 1, result: { assetIds: ["p3"] } } }] });
  await patch({ mockups: ["p1", "p2", "p3"].map((assetId) => ({ assetId, description: "", wardrobe: "" })) });
  await waitFor(() => expect(screen.getAllByRole("button", { name: /Look at version/ })).toHaveLength(3));
  expect(screen.getAllByText("On its way")).toHaveLength(2);
});

it("asks which front it is before anything is made from it, and only once", async () => {
  await patch({ sheet: [{ id: "f", place: "front", assetId: "p1", candidateIds: ["p2"] }] });
  show();
  expect(await button("Use the new one")).toBeDefined();
  expect(screen.queryByRole("button", { name: "Make Margo whole" })).toBeNull();
  await userEvent.click(await button("Use the one you have"));
  expect(await button("Make Margo whole")).toBeDefined();
  cleanup();
  show();
  expect(await button("Make Margo whole")).toBeDefined();
  // One that came after that is a new question, and the old one waiting behind it is none.
  await patch({ sheet: [{ id: "f", place: "front", assetId: "p1", candidateIds: ["p3", "p2"] }] });
  await userEvent.click(await button("Use the new one"));
  expect(filled()).toEqual([["front", "p3", ["p1", "p2"]]]);
  expect(await button("Make Margo whole")).toBeDefined();
  // Back to an older one, he has chosen too.
  await userEvent.click(await button("Look at Front"));
  await userEvent.click(await button("Look at Margo one.png"));
  await userEvent.click(await button("Use this one"));
  expect(filled()[0]?.[1]).toBe("p1");
  expect(screen.queryByRole("button", { name: "Use the new one" })).toBeNull();
});
