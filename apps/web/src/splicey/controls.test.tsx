// Splicey's `snapshot` and `act`: an ask comes from the studio, the page does it through the UI SDK, and the answer goes back.
import { act, cleanup, render, screen, waitFor } from "@testing-library/react";
import { Star } from "lucide-react";
import { useEffect, useState } from "react";
import { afterEach, beforeAll, beforeEach, expect, it, vi } from "vitest";
import { type Ask, type AskAnswer, askAnswer } from "../protocol/splicey";
import { DraftText } from "../shell/DraftText";
import { EditableText } from "../shell/EditableText";
import { useOnlyKeysOf } from "../shell/commands";
import { go } from "../shell/router";
import { type Store, StoreProvider, useEntity } from "../store";
import { openFilm, PROJECT } from "../test/film";
import { openBox } from "../memo";
import { land } from "../memo/landing";
import { Button, Dialog, IconButton, SegmentedControl, Slider } from "../ui";
import { does, is } from "../ui/is";
import { pressingNow } from "../ui/pressing";
import { executeUiAction, startUiAgent } from "./agent";
import { Hands } from "./hands";

let store: Store;
let hands: Hands;
const answers: AskAnswer[] = [];
const did: string[][] = [];
const points: (string | undefined)[] = [];
let asks = 0;
/** Runs once the page has begun with an `act`, right after it was pointed at. */
let meanwhile: (() => void) | undefined;

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  // jsdom has no top layer, and says that no sheet is in front.
  const matches = Element.prototype.matches;
  const inTopLayer = function (this: HTMLDialogElement, selector: string) { return selector === ":modal" ? this.open : matches.call(this, selector); };
  Object.defineProperty(HTMLDialogElement.prototype, "matches", { configurable: true, value: inTopLayer });
  startUiAgent();
});

beforeEach(async () => {
  ({ store } = await openFilm([{ id: "s1", title: "The couch", action: "Gail waves." }]));
  go(`/p/${PROJECT}/rough-cut`);
  for (const all of [answers, did, points]) all.length = 0;
  vi.spyOn(store.api, "takeAsk").mockResolvedValue();
  // What the server passes on is only what the protocol has.
  vi.spyOn(store.api, "answerAsk").mockImplementation(async (_, { answer }) => void answers.push(askAnswer.parse(JSON.parse(JSON.stringify(answer)))));
  // The director has heard every price there is, and said yes. `act` takes no yes.
  const told = { words: "Yes, 18.75 credits is fine. Do it.", known: { map: undefined, replies: ["It costs 18.75 credits."] } };
  hands = new Hands(store, { page: "me", told: () => told, point: (name) => {
    points.push(name);
    if (name === undefined && meanwhile) queueMicrotask(meanwhile);
  }, did: (_, changeIds) => did.push([...changeIds]) });
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockReturnValue(new DOMRect(0, 0, 50, 50));
});
afterEach(() => {
  meanwhile = undefined;
  hands.close();
  cleanup();
  vi.restoreAllMocks();
  store.close();
  go("/");
});

const show = (page: React.ReactNode) => render(<StoreProvider store={store}>{page}</StoreProvider>);
async function ask(what: Ask): Promise<AskAnswer> {
  const { length } = answers;
  act(() => store.asks.hear({ id: `ask-${(asks += 1)}`, jobId: "job", page: "me", ask: what }));
  await waitFor(() => expect(answers.length).toBe(length + 1), { timeout: 5_000 });
  return answers[length]!;
}
const controls = async () => (await ask({ do: "snapshot" })).controls ?? [];
const refOf = async (label: string) => (await controls()).find((one) => one.label === label)?.ref ?? `no ${label}`;
const scene = () => store.get("scene", "s1")?.data;
const retitle = (title: string) => store.change("Name the scene", (tx) => tx.patch("scene", "s1", { title }));

const VIEWS = [{ value: "open", label: "Open" }, { value: "approved", label: "Approved" }];
/** Controls that change the film, as the rooms have them. */
function Room() {
  const now = useEntity("scene", "s1")?.data;
  return (
    <article {...is("scene", "s1")}>
      <Button onClick={() => retitle("The sofa")}>Rename</Button>
      <Slider label="Length" value={now?.title.length ?? 0} onChange={(length) => retitle("x".repeat(length))} />
      <SegmentedControl label="Status" value={now?.status ?? "open"} options={VIEWS} onChange={(status) => store.change("Say yes", (tx) => tx.patch("scene", "s1", { status: status as "open" }))} />
    </article>
  );
}

it("lists what can be used, and says what only the director may press", async () => {
  show(
    <>
      <Room />
      <Button {...does("Sends 4 shots off", { cost: 1875 })}>Shoot</Button>
      <Button disabled>Later</Button>
      <div hidden><Button>Hidden</Button></div>
      <aside className="splicey"><Button>His own</Button></aside>
    </>,
  );
  const answer = await ask({ do: "snapshot" });
  expect(answer).toMatchObject({ isDone: true });
  expect(answer.map).toBeUndefined();
  const all = answer.controls ?? [];
  expect(all.map(({ label }) => label)).toEqual(["Rename", "Length", "Status", "Shoot", "Later"]);
  expect(all[1]).toMatchObject({ is: "slider", value: 9, min: 0, max: 100, actions: ["setValue"] });
  expect(all[2]).toMatchObject({ is: "segmented-control", value: "open", items: VIEWS, actions: ["setValue"] });
  expect(all[3]).toMatchObject({ onlyDirector: "Sends 4 shots off", actions: [] });
  expect(all[4]).toMatchObject({ isOff: true, actions: [] });
  expect(did.flat()).toEqual([]);
});

it("stays small on a page with too much on it, and says that there is more", async () => {
  show(<>{Array.from({ length: 130 }, (_, index) => <SegmentedControl key={index} label={`Choice ${index}`} value="0" options={Array.from({ length: 10 }, (_, at) => ({ value: String(at), label: `Ü${at} `.repeat(30) }))} onChange={() => undefined} />)}</>);
  const { controls: some = [], hasMore } = await ask({ do: "snapshot" });
  expect(some.length).toBeGreaterThan(5);
  expect(some.length).toBeLessThan(130);
  expect(hasMore).toBe(true);
  expect(new TextEncoder().encode(JSON.stringify(some)).length).toBeLessThan(41_000);
});

it("neither lists nor uses anything behind a sheet", async () => {
  const pressed = vi.fn();
  const page = (open: boolean) => <StoreProvider store={store}><Button onClick={pressed}>Behind</Button><Slider label="Volume" value={4} onChange={pressed} /><Dialog open={open} onClose={() => undefined} title="Shoot?" confirm="Spend 18.75" cost={1875} onConfirm={pressed}>One shot.</Dialog></StoreProvider>;
  const { rerender } = render(page(false));
  const [behind, volume] = [await refOf("Behind"), await refOf("Volume")];
  rerender(page(true));
  const all = await controls();
  expect(all.map(({ label }) => label)).toEqual(["Shoot?", "Cancel", "Spend 18.75"]);
  expect(JSON.stringify(all)).not.toMatch(/Behind|Volume/);
  expect(await ask({ do: "act", ref: behind, action: "press" })).toMatchObject({ isDone: false, says: "That is behind the sheet that is open." });
  expect(await ask({ do: "act", ref: volume, action: "setValue", value: 5 })).toMatchObject({ isDone: false });
  // By its words on the sheet, too.
  expect(await ask({ do: "act", ref: await refOf("Shoot?"), action: "press", value: "Spend 18.75" })).toMatchObject({ isDone: false, says: expect.stringContaining("Only the director") });
  expect(pressed).not.toHaveBeenCalled();
});

it.each([
  ["a button", "Rename", "press", undefined, { title: "The sofa" }],
  ["a slider", "Length", "setValue", 4, { title: "xxxx" }],
  ["a choice", "Status", "setValue", "approved", { status: "approved" }],
] as const)("uses %s, and one undo takes it back", async (_, label, action, value, after) => {
  show(<Room />);
  const before = scene();
  const answer = await ask({ do: "act", ref: await refOf(label), action, ...(value !== undefined && { value }) });
  expect(answer).toMatchObject({ isDone: true, map: { page: `/p/${PROJECT}/rough-cut` } });
  expect(scene()).toMatchObject(after);
  // The turn has it for its own Undo, and Cmd+Z has it too.
  expect(did.at(-1)).toEqual([store.steps.at(-1)?.changeId]);
  act(() => void store.undo());
  expect(scene()).toEqual(before);
});

it("shows the director a button before it is pressed", async () => {
  show(<Room />);
  await ask({ do: "act", ref: await refOf("Rename"), action: "press" });
  expect(points).toEqual(["scene1-rename", undefined]);
});

/** Saves a moment after the press: in an effect, or once something came back. */
function Later({ wait = 0, onPress }: { wait?: number; onPress?: () => void }) {
  const [isPressed, setPressed] = useState(false);
  useEffect(() => {
    if (!isPressed) return undefined;
    const timer = setTimeout(() => retitle("Later"), wait);
    return () => clearTimeout(timer);
  }, [isPressed, wait]);
  return <Button onClick={() => { onPress?.(); setPressed(true); }}>Save</Button>;
}

it("has what a press leads to a moment later in the same undo", async () => {
  show(<Later wait={80} />);
  await ask({ do: "act", ref: await refOf("Save"), action: "press" });
  expect(scene()?.title).toBe("Later");
  expect(did.at(-1)).toEqual([store.steps.at(-1)?.changeId]);
  act(() => void store.undo());
  expect(scene()?.title).toBe("The couch");
});

it("has nothing of the director's in its undo when it was refused, and says so at once", async () => {
  show(<><Room /><Button {...does("Sends 4 shots off", { cost: 1875 })}>Shoot</Button></>);
  const ref = await refOf("Shoot");
  // A change that comes with no touch, while the page looks at the ask, and one right after the refusal.
  meanwhile = () => act(() => retitle("Theirs"));
  const timers = vi.spyOn(globalThis, "setTimeout");
  expect(await ask({ do: "act", ref, action: "press" })).toMatchObject({ isDone: false, says: expect.stringContaining("Only the director") });
  // He looks every 50 ms whether the page is quiet, and here there is nothing to look for.
  expect(timers.mock.calls.filter(([, ms]) => ms === 50)).toEqual([]);
  act(() => retitle("Theirs too"));
  await new Promise((done) => setTimeout(done, 250));
  expect(store.steps).toHaveLength(2);
  expect(did.flat()).toEqual([]);
});

it("leaves out words the director said before, which come in after the press", async () => {
  show(<Room />);
  const close = openBox("note", ({ text }) => {
    retitle(text);
    return true;
  });
  const waiting = ask({ do: "act", ref: await refOf("Rename"), action: "press" });
  await waitFor(() => expect(scene()?.title).toBe("The sofa"));
  act(() => void land({ memoId: "memo", index: 0, box: "note", text: "The bench", from: 0, to: 1 }));
  await waiting;
  close();
  expect(scene()?.title).toBe("The bench");
  expect(did.at(-1)).toEqual([store.steps.at(-2)?.changeId]);
});

/** A slider that moves. */
function Moving({ onMove }: { onMove: () => void }) {
  const [value, setValue] = useState(1);
  return <Slider label="Play" value={value} onChange={(next) => { onMove(); setValue(next); }} />;
}

it.each([
  ["button", { action: "press" }],
  ["slider", { action: "setValue", args: [7] }],
] as const)("refuses a %s that went away before it was used, and never says it is done", async (role, step) => {
  // The SDK finds it, waits, and only then asks whether it may. It goes at every moment there is in between, and once after it was used.
  const outcomes = new Set<string>();
  for (const moments of [0, 1, 2, 3, 4, 5, 6, 7, 100]) {
    const used = vi.fn();
    const { unmount } = show(<div>{role === "button" ? <Button onClick={used}>Play</Button> : <Moving onMove={used} />}</div>);
    const control = screen.getByRole(role, { name: "Play" });
    const answer = executeUiAction({ ref: "Play", action: step.action, ...("args" in step && { args: [...step.args] }) });
    for (let each = 0; each < moments; each += 1) await Promise.resolve();
    control.remove();
    const { isDone, says } = await answer;
    expect(used, `after ${moments}: ${says}`).toHaveBeenCalledTimes(isDone ? 1 : 0);
    outcomes.add(says);
    unmount();
  }
  // Some went before the last look, and some were used in time.
  expect(outcomes).toContain("That isn’t on the screen.");
  expect(outcomes).toContain("Done.");
});

it("never takes the director's own words along, though they were written meanwhile", async () => {
  show(<><Room /><EditableText kind="scene" id="s1" field="action" label="Scene action" /></>);
  const waiting = ask({ do: "act", ref: await refOf("Rename"), action: "press" });
  await waitFor(() => expect(scene()?.title).toBe("The sofa"));
  act(() => {
    screen.getByRole("textbox", { name: "Scene action" }).focus();
    store.edit("scene", "s1", "action", "Gail sits.", "Gail waves.");
  });
  await waiting;
  expect(store.steps.slice(-2).map(({ label }) => label)).toEqual(["Name the scene", "Edit scene"]);
  expect(did.at(-1)).toEqual([store.steps.at(-2)?.changeId]);
});

it("refuses whatever costs, can't be undone or is only the director's, even after a yes", async () => {
  const pressed = vi.fn();
  // The last two were marked for Splicey's hands, and nobody told the UI SDK.
  show(
    <>
      <Button onClick={pressed} {...does("Sends 4 shots off", { cost: 1875 })}>Priced</Button>
      <Button onClick={pressed} {...does("Sends them all off", { cost: "unknown" })}>Unknown</Button>
      <IconButton onClick={pressed} label="Final" icon={<Star />} {...does("Locks it for good", { isFinal: true })} />
      <div data-agent-confirm="Publishes it"><Button onClick={pressed}>Confirmed</Button><Slider label="Reach" value={4} onChange={pressed} /></div>
      <Button onClick={pressed} data-cost="1875">Cost alone</Button>
      <Button onClick={pressed} data-final="">Final alone</Button>
    </>,
  );
  for (const label of ["Priced", "Unknown", "Final", "Confirmed", "Cost alone", "Final alone"]) {
    expect(await ask({ do: "act", ref: await refOf(label), action: "press" }), label).toMatchObject({ isDone: false, says: expect.stringContaining("Only the director can do this") });
  }
  expect(await ask({ do: "act", ref: await refOf("Reach"), action: "setValue", value: 9 })).toMatchObject({ isDone: false });
  expect(pressed).not.toHaveBeenCalled();
  // `press` is the way to pay, with the price the director had heard.
  expect(await ask({ do: "press", name: "priced", centicredits: 1875 })).toMatchObject({ isDone: true });
  expect(pressed).toHaveBeenCalledOnce();
});

it("lets nothing be spent by a press that is safe itself, and passes on what the director said", async () => {
  const pressed = vi.fn(() => pressingNow());
  show(<Button onClick={pressed}>Play</Button>);
  await ask({ do: "act", ref: await refOf("Play"), action: "press" });
  expect(pressed).toHaveReturnedWith({ limit: 0, words: "Yes, 18.75 credits is fine. Do it." });
});

it("sets nothing while the director is typing, but may after they sent Splicey their words", async () => {
  show(<><Room /><EditableText kind="scene" id="s1" field="action" label="Scene action" /><aside className="splicey"><textarea aria-label="To Splicey" /></aside></>);
  const [length, action] = [await refOf("Length"), await refOf("Scene action")];
  const field = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Scene action" });
  act(() => field.focus());
  for (const what of [{ ref: length, value: 3 }, { ref: action, value: "Gone." }]) {
    expect(await ask({ do: "act", action: "setValue", ...what })).toMatchObject({ isDone: false, says: expect.stringContaining("The director is typing") });
  }
  expect(field.value).toBe("Gail waves.");
  expect(document.activeElement).toBe(field);
  expect(store.steps).toEqual([]);

  const own = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "To Splicey" });
  act(() => own.focus());
  own.value = "And then";
  expect(await ask({ do: "act", ref: length, action: "setValue", value: 3 })).toMatchObject({ isDone: false });
  own.value = "";
  expect(await ask({ do: "act", ref: length, action: "setValue", value: 3 })).toMatchObject({ isDone: true });
  expect(await ask({ do: "act", ref: action, action: "setValue", value: "Gail bows." })).toMatchObject({ isDone: true });
  expect(scene()?.action).toBe("Gail bows.");
  expect(document.activeElement).toBe(own);
  expect(did.at(-1)).toEqual([store.steps.at(-1)?.changeId]);
});

it("saves a field that saves when somebody leaves it", async () => {
  show(<DraftText name="title" label="Title" value="The couch" onFinish={retitle} />);
  expect(await ask({ do: "act", ref: await refOf("Title"), action: "setValue", value: "The sofa" })).toMatchObject({ isDone: true });
  expect(scene()?.title).toBe("The sofa");
  expect(did.at(-1)).toHaveLength(1);
});

/** A film that is on for other people. */
function Shown() {
  useOnlyKeysOf("Showing");
  return null;
}

it("says so when there is no such control or no value, and touches nothing while a film is shown", async () => {
  show(<Room />);
  const ref = await refOf("Length");
  expect(await ask({ do: "act", ref: "c9999", action: "press" })).toMatchObject({ isDone: false });
  expect(await ask({ do: "act", ref, action: "setValue" })).toMatchObject({ isDone: false, says: expect.stringContaining("value") });
  expect(await ask({ do: "act", ref, action: "setValue", value: 4000 })).toMatchObject({ isDone: false });
  const shown = show(<Shown />);
  expect(await ask({ do: "act", ref, action: "setValue", value: 3 })).toMatchObject({ isDone: false, says: expect.stringContaining("showing something to other people") });
  shown.unmount();
  expect(store.steps).toEqual([]);
});
