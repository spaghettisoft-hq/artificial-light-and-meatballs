import { act, cleanup, fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import type { DataOf } from "../protocol";
import { listenForKeys, registerCommands } from "../shell/commands";
import { go, here } from "../shell/router";
import { undoCommands } from "../shell/undo";
import { type Store, StoreProvider } from "../store";
import { beatsOf, scenesOf } from "../story/read";
import { openFilm, PROJECT } from "../test/film";
import type { FakeStudio } from "../test/studio";
import { isMac } from "../ui/keys";
import WriteRoom from "./WriteRoom";

let store: Store;
let studio: FakeStudio;
let closing: (() => void)[] = [];

beforeEach(() => {
  localStorage.clear();
  closing = [listenForKeys()];
});
afterEach(() => {
  cleanup();
  for (const close of closing) close();
  store.close();
});

async function open(project: Partial<DataOf<"project">> = {}, at = ""): Promise<void> {
  ({ store, studio } = await openFilm([], project));
  closing.push(registerCommands(undoCommands(store)));
  go(`/p/${PROJECT}/script${at}`);
  render(<StoreProvider store={store}><WriteRoom projectId={PROJECT} /></StoreProvider>);
  await screen.findByRole("region", { name: "I have a script" });
}
const SCRIPT = "INT. KITCHEN - NIGHT\n\nA man listens to his fridge.\n\nDAVE\n(quietly)\nIs it — ready?\n\nFRIDGE\nOver & out.\n\nEXT. STREET - DAY\n\nIt rains.";
const script = () => scenesOf(store, PROJECT).map((scene) => [scene.data.title, scene.data.action, ...beatsOf(store, scene).map(({ data }) => [data.speaker, data.action, data.line].filter(Boolean).join(": "))]);
const SCENES = [["INT. KITCHEN - NIGHT", "A man listens to his fridge.", "DAVE: quietly: Is it — ready?", "FRIDGE: Over & out."], ["EXT. STREET - DAY", "It rains.", ""]];
const upload = (file: File) => userEvent.upload(screen.getByLabelText("Upload a script", { selector: "input" }), file, { applyAccept: false });
const ways = () => ["I have a script", "Build it with ALM"].map((name) => screen.queryByRole("region", { name }) !== null);
const jobs = () => store.list("job", PROJECT).map(({ data }) => [data.type, data.input]);
const undo = () => userEvent.keyboard(isMac ? "{Meta>}z{/Meta}" : "{Control>}z{/Control}");

describe("an empty script has two ways in", () => {
  it("takes a file word for word as one step, which one undo takes back", async () => {
    await open();
    expect(ways()).toEqual([true, true]);
    await upload(new File([SCRIPT], "Pilot.FOUNTAIN"));
    await waitFor(() => expect(script()).toEqual(SCENES));
    expect(ways()).toEqual([false, false]);
    // They read it from the top.
    expect(document.activeElement).toBe(screen.getAllByRole("textbox", { name: "Scene heading" })[0]);
    // Nobody is asked to do anything with it.
    expect(jobs()).toEqual([]);
    await undo();
    expect(script()).toEqual([]);
    expect(ways()).toEqual([true, true]);
    act(() => void store.redo());
    expect(script()).toEqual(SCENES);
  });

  it("takes a file that is dropped anywhere on it, and what is pasted or typed as before", async () => {
    await open();
    fireEvent.drop(screen.getByRole("region", { name: "Build it with ALM" }), { dataTransfer: { types: ["Files"], files: [new File([SCRIPT], "pilot.txt")], getData: () => "" } });
    await waitFor(() => expect(script()).toEqual(SCENES));
    act(() => void store.undo());
    await userEvent.click(screen.getByRole("button", { name: "Paste or type it" }));
    expect(document.activeElement).toBe(screen.getByRole("textbox", { name: "First line" }));
    await userEvent.paste(SCRIPT);
    expect(script()).toEqual(SCENES);
  });

  it("says why it can't read a file, and what to do", async () => {
    await open();
    await upload(new File(["%PDF-1.7\n1 0 obj\n<< /Type /Page >>\nendobj"], "scan.pdf"));
    expect((await screen.findByRole("alert")).textContent).toBe("ALM can’t read scan.pdf. It has only pictures of its pages and no text, as a scan has. Paste the words, or save it as .docx or .txt.");
    await upload(new File(["words"], "pilot.fdx"));
    await waitFor(() => expect(screen.getByRole("alert").textContent).toContain("Choose a .docx, .pdf, .fountain, .md or .txt file"));
    expect(script()).toEqual([]);
    await upload(new File(["GAIL: Yes."], "pilot.txt"));
    await waitFor(() => expect(script()).toEqual([["", "", "GAIL: Yes."]]));
  });

  it("puts what somebody typed while the file was read before it, and loses neither", async () => {
    await open();
    const slow = new File([], "pilot.txt");
    let arrive = () => undefined as void;
    slow.arrayBuffer = () => new Promise((done) => (arrive = () => done(new TextEncoder().encode("# Later\n\nGAIL: Yes.").buffer)));
    Object.defineProperty(slow, "size", { value: 9 });
    await upload(slow);
    expect(screen.getByRole<HTMLButtonElement>("button", { name: "Reading it" }).disabled).toBe(true);
    await userEvent.type(screen.getByRole("textbox", { name: "First line" }), "Hello.");
    arrive();
    await waitFor(() => expect(script()).toEqual([["", "", "Hello."], ["Later", "", "GAIL: Yes."]]));
  });

  it("starts the writers with the idea he writes right there, and shows them in the same place", async () => {
    await open({ idea: "A lamp hums." });
    const way = within(screen.getByRole("region", { name: "Build it with ALM" }));
    const idea = way.getByRole<HTMLTextAreaElement>("textbox", { name: "The idea" });
    expect(idea.value).toBe("A lamp hums.");
    await userEvent.type(idea, " Nobody else hears it, and that is the whole trouble. ".repeat(5));
    // It is longer than a page of its own would need by now, and he is still where he was.
    expect(document.activeElement).toBe(idea);
    expect(here()).toEqual({ kind: "project", id: PROJECT, room: "script", at: {} });
    await userEvent.click(way.getByRole("button", { name: "Start the writers" }));
    await waitFor(() => expect(jobs()).toEqual([["pitch", expect.objectContaining({ round: 1, run: expect.any(String) as string })]]));
    expect(store.get("project", PROJECT)?.data.idea).toBe(idea.value);
    expect(await screen.findAllByText("Waiting for a turn")).toHaveLength(3);
    expect(here()).toMatchObject({ room: "script", at: {} });
    expect(ways()).toEqual([false, false]);
  });

  it("asks for an idea first, and leads to drafts side by side too", async () => {
    await open();
    const start = screen.getByRole<HTMLButtonElement>("button", { name: "Start the writers" });
    expect(start.disabled).toBe(true);
    await userEvent.type(screen.getByRole("textbox", { name: "The idea" }), "A lamp hums.");
    expect(start.disabled).toBe(false);
    await userEvent.click(screen.getByRole("button", { name: "See three takes on it" }));
    expect(here()).toMatchObject({ room: "script", at: { view: "pitches" } });
    await waitFor(() => expect(jobs().map(([type]) => type)).toEqual(["pitch"]));
    expect(jobs()[0]?.[1]).not.toHaveProperty("run");
  });

  it("starts nobody beside somebody who is at it, and still takes his own script", async () => {
    ({ store, studio } = await openFilm([], { idea: "A lamp hums." }));
    await studio.write({ label: "Work", ops: [{ op: "create", kind: "job", id: "j1", projectId: PROJECT, data: { type: "pitch", input: { round: 1, run: "r1" }, status: "running", attempt: 1 } }] });
    await waitFor(() => expect(store.get("job", "j1")).toBeDefined());
    go(`/p/${PROJECT}/script?view=blank`);
    render(<StoreProvider store={store}><WriteRoom projectId={PROJECT} /></StoreProvider>);
    const way = within(await screen.findByRole("region", { name: "Build it with ALM" }));
    expect(way.getAllByRole("button").map(({ textContent }) => textContent)).toEqual(["Back to the writers"]);
    expect(way.queryByRole("textbox")).toBeNull();
    await upload(new File([SCRIPT], "pilot.txt"));
    await waitFor(() => expect(script()).toEqual(SCENES));
    expect(jobs()).toHaveLength(1);
  });
});
