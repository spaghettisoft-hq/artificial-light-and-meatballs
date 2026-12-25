import { render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { Star } from "lucide-react";
import { useRef, useState } from "react";
import { beforeAll, describe, expect, it, vi } from "vitest";
import { AskField, Button, Dialog, IconButton, InlineText, MenuButton, SegmentedControl, Slider } from "../ui";
import { BareButton } from "../ui/Button";
import { does } from "../ui/is";
import { pressAs, pressForNothing, pressingNow } from "../ui/pressing";
import { captureUiSnapshot, executeUiAction, startUiAgent } from "./agent";

beforeAll(() => {
  HTMLDialogElement.prototype.showModal ??= function (this: HTMLDialogElement) { this.open = true; };
  HTMLDialogElement.prototype.close ??= function (this: HTMLDialogElement) { this.open = false; };
  // jsdom has no top layer, and says that no sheet is in front.
  const matches = Element.prototype.matches;
  const inTopLayer = function (this: HTMLDialogElement, selector: string) { return selector === ":modal" ? this.open : matches.call(this, selector); };
  Object.defineProperty(HTMLDialogElement.prototype, "matches", { configurable: true, value: inTopLayer });
  HTMLElement.prototype.showPopover ??= () => undefined;
  HTMLElement.prototype.hidePopover ??= () => undefined;
  // What main.tsx does, before anything renders.
  startUiAgent();
});

const named = (label: string) => captureUiSnapshot().controls.find((one) => one.label === label && !one.offPage);
const press = (ref: string) => executeUiAction({ ref, action: "press" });

describe("what an agent sees", () => {
  it("names each control, with its state and what can be done with it", () => {
    const options = [{ value: "board", label: "Board" }, { value: "script", label: "Script" }];
    render(
      <>
        <Button keys="mod+k">Play</Button>
        <IconButton label="Favorite" icon={<Star />} pressed />
        <Button disabled>Later</Button>
        <Slider label="Volume" value={40} onChange={() => undefined} />
        <SegmentedControl label="View" value="board" options={options} onChange={() => undefined} />
        <InlineText label="Title" value="Whistle-Stop" onChange={() => undefined} />
        <Button {...does("Sends 4 shots off", { cost: 1875 })}>Shoot</Button>
      </>,
    );
    expect(named("Favorite")).toMatchObject({ component: "button", actions: ["press"] });
    expect(named("Later")).toMatchObject({ disabled: true, actions: [] });
    expect(named("Volume")).toMatchObject({ component: "slider", value: 40, min: 0, max: 100, actions: ["setValue"] });
    expect(named("View")).toMatchObject({ component: "segmented-control", value: "board", items: options, actions: ["setValue"] });
    expect(named("Title")).toMatchObject({ component: "textarea", value: "Whistle-Stop", actions: ["setValue"] });
    expect(named("Shoot")).toMatchObject({ component: "button", confirm: "Sends 4 shots off" });
    expect(captureUiSnapshot().controls.some(({ label }) => label?.startsWith("Play"))).toBe(true);
  });

  it("sees only the sheet while one is open", async () => {
    const onBehind = vi.fn();
    const Page = ({ open }: { open: boolean }) => (
      <>
        <Button onClick={onBehind}>Behind</Button>
        <Dialog open={open} onClose={() => undefined} title="Shoot 4 shots?" confirm="Spend 18.75" cost={1875} onConfirm={() => undefined}>For the first scene.</Dialog>
      </>
    );
    const { rerender } = render(<Page open={false} />);
    const ref = named("Behind")?.ref ?? "";
    expect(ref).not.toBe("");
    rerender(<Page open />);
    expect(named("Behind")).toBeUndefined();
    expect(named("Shoot 4 shots?")).toMatchObject({ component: "dialog", open: true, buttons: ["Cancel", "Spend 18.75"] });
    expect(await press(ref)).toEqual({ isDone: false, says: "That is behind the sheet that is open." });
    expect(onBehind).not.toHaveBeenCalled();
  });
});

describe("what an agent may do", () => {
  it("presses a button, and nothing that comes of it may cost anything", async () => {
    const pressed = vi.fn(() => pressingNow()?.limit);
    render(<Button onClick={pressed}>Play</Button>);
    expect(await press("Play")).toEqual({ isDone: true, says: "Done." });
    expect(pressed).toHaveBeenCalledOnce();
    expect(pressed).toHaveReturnedWith(0);
    expect(pressingNow()).toBeUndefined();
    await userEvent.click(screen.getByRole("button", { name: "Play" }));
    expect(pressed).toHaveBeenCalledTimes(2);
  });

  it("changes a control or shuts a sheet, and nothing that comes of it may cost anything", async () => {
    const heard = vi.fn((_what: string) => pressingNow()?.limit);
    function Page() {
      const search = useRef<HTMLInputElement>(null);
      return (
        <>
          <Slider label="Volume" value={40} onChange={() => heard("Volume")} />
          <SegmentedControl label="View" value="board" options={[{ value: "board", label: "Board" }, { value: "script", label: "Script" }]} onChange={() => heard("View")} />
          <InlineText label="Title" value="Mine" onChange={() => heard("Title")} />
          <AskField ref={search} label="Search" placeholder="Find" value="" onChange={() => heard("Search")} onEnter={() => undefined} />
        </>
      );
    }
    const { unmount } = render(<Page />);
    for (const [ref, value] of [["Volume", 65], ["View", "script"], ["Title", "Theirs"], ["Search", "train"]] as const) {
      heard.mockClear();
      await executeUiAction({ ref, action: "setValue", args: [value] });
      expect(heard).toHaveBeenCalledExactlyOnceWith(ref);
      expect(heard).toHaveReturnedWith(0);
      expect(pressingNow()).toBeUndefined();
    }
    unmount();

    heard.mockClear();
    render(<Dialog open onClose={() => heard("Shoot?")} title="Shoot?" confirm="Spend 18.75" cost={1875} onConfirm={() => undefined}>One shot.</Dialog>);
    await executeUiAction({ ref: "Shoot?", action: "setOpen", args: [false] });
    expect(heard).toHaveBeenCalledExactlyOnceWith("Shoot?");
    expect(heard).toHaveReturnedWith(0);
    expect(pressingNow()).toBeUndefined();
  });

  it("leaves a press that has a limit of its own alone", async () => {
    const yes = { limit: 500, words: "Yes, 5 is fine." };
    pressAs(yes, () => {
      pressForNothing();
      expect(pressingNow()).toBe(yes);
      pressAs({ limit: 0, words: "" }, () => expect(pressingNow()?.limit).toBe(0));
      expect(pressingNow()).toBe(yes);
    });
    expect(pressingNow()).toBeUndefined();

    // The other way around, the click from code has its limit back until it is over.
    pressForNothing();
    pressAs(yes, () => expect(pressingNow()).toBe(yes));
    expect(pressingNow()?.limit).toBe(0);
    await Promise.resolve();
    expect(pressingNow()).toBeUndefined();
  });

  it("never presses what spends or can't be undone", async () => {
    const onClick = vi.fn();
    render(
      <>
        <Button onClick={onClick} {...does("Sends 4 shots off", { cost: 1875 })}>Shoot</Button>
        <Button onClick={onClick} {...does("Sends them all off", { cost: "unknown" })}>Shoot all</Button>
        <IconButton label="Lock" icon={<Star />} onClick={onClick} {...does("Locks it for good", { isFinal: true })} />
        <div data-agent-confirm="Publishes it"><Button onClick={onClick}>Publish</Button></div>
      </>,
    );
    for (const [name, what] of [["Shoot", "Sends 4 shots off"], ["Shoot all", "Sends them all off"], ["Lock", "Locks it for good"], ["Publish", "Publishes it"]] as const) {
      const ref = named(name)?.ref ?? "";
      expect(await press(ref)).toEqual({ isDone: false, says: `Only the director can do this: ${what}` });
    }
    expect(onClick).not.toHaveBeenCalled();
  });

  it("says no in a sheet that spends, but never yes", async () => {
    const onClose = vi.fn();
    const onConfirm = vi.fn();
    render(<Dialog open onClose={onClose} title="Shoot?" confirm="Spend 18.75" cost={1875} onConfirm={onConfirm}>One shot.</Dialog>);
    for (const step of [{ ref: "Spend 18.75", action: "press" }, { ref: "Shoot?", action: "press", args: ["Spend 18.75"] }]) {
      expect(await executeUiAction(step)).toEqual({ isDone: false, says: "Only the director can do this: Says yes to this: Shoot?" });
    }
    expect(onConfirm).not.toHaveBeenCalled();
    expect((await press("Cancel")).isDone).toBe(true);
    expect(onClose).toHaveBeenCalledOnce();
  });

  it("opens a menu and picks from it", async () => {
    const onSelect = vi.fn(() => pressingNow()?.limit);
    render(<MenuButton label="More" icon={<Star />} items={[{ id: "copy", label: "Duplicate", onSelect }]} />);
    expect((await press("More")).isDone).toBe(true);
    const menu = captureUiSnapshot().controls.find(({ component }) => component === "menu");
    expect(menu).toMatchObject({ label: "More", open: true, buttons: ["Duplicate"] });
    expect((await executeUiAction({ ref: menu?.ref ?? "", action: "press", args: ["Duplicate"] })).isDone).toBe(true);
    expect(onSelect).toHaveReturnedWith(0);
    expect(captureUiSnapshot().controls.some(({ component, offPage }) => component === "menu" && !offPage)).toBe(false);
  });

  it("moves a slider and a choice, within what they take", async () => {
    function Sound() {
      const [volume, setVolume] = useState(40);
      const [view, setView] = useState("board");
      return (
        <>
          <Slider label="Volume" value={volume} onChange={setVolume} />
          <SegmentedControl label="View" value={view} options={[{ value: "board", label: "Board" }, { value: "script", label: "Script" }]} onChange={setView} />
        </>
      );
    }
    render(<Sound />);
    expect((await executeUiAction({ ref: "Volume", action: "setValue", args: [65] })).isDone).toBe(true);
    expect(screen.getByRole<HTMLInputElement>("slider").value).toBe("65");
    expect((await executeUiAction({ ref: "Volume", action: "setValue", args: [400] })).isDone).toBe(false);
    expect((await executeUiAction({ ref: "View", action: "setValue", args: ["Script"] })).isDone).toBe(true);
    expect(screen.getByRole<HTMLInputElement>("radio", { name: "Script" }).checked).toBe(true);
    expect((await executeUiAction({ ref: "View", action: "setValue", args: ["Nowhere"] })).isDone).toBe(false);
  });

  it("writes in a field, but never while the director is in one", async () => {
    const log = vi.fn();
    function Fields() {
      const [title, setTitle] = useState("Mine");
      const [search, setSearch] = useState("");
      const searchField = useRef<HTMLInputElement>(null);
      return (
        <>
          <InlineText label="Title" value={title} onChange={(text, base) => { log(text, base); setTitle(text); }} />
          <AskField ref={searchField} label="Search" placeholder="Find" value={search} onChange={setSearch} onEnter={() => undefined} />
        </>
      );
    }
    render(<Fields />);
    const title = screen.getByRole<HTMLTextAreaElement>("textbox", { name: "Title" });
    expect((await executeUiAction({ ref: "Title", action: "setValue", args: ["Theirs"] })).isDone).toBe(true);
    expect(title.value).toBe("Theirs");
    expect(log.mock.calls).toEqual([["Theirs", "Mine"]]);
    const search = screen.getByRole<HTMLInputElement>("textbox", { name: "Search" });
    expect(await executeUiAction({ ref: "Search", action: "setValue", args: ["train"] })).toEqual({ isDone: true, says: "Done." });
    expect(search.value).toBe("train");

    await userEvent.type(title, " and mine");
    for (const ref of ["Title", "Search"]) {
      expect(await executeUiAction({ ref, action: "setValue", args: ["Gone"] })).toEqual({ isDone: false, says: "The director is typing, so no text was changed." });
    }
    expect(title.value).toBe("Theirs and mine");
    expect(search.value).toBe("train");
    expect(document.activeElement).toBe(title);
  });
});

describe("a bare button", () => {
  it("is a plain button, with only what it was given", () => {
    const ref = { current: null as HTMLButtonElement | null };
    const { container } = render(
      <>
        <BareButton ref={ref} className="card-tile" style={{ opacity: 0.5 }} aria-pressed data-scene="s1" tabIndex={-1}><i>1</i>Arrival</BareButton>
        <BareButton type="submit" disabled>Send</BareButton>
      </>,
    );
    const [tile, send] = container.children;
    expect(tile).toBe(ref.current);
    expect(tile?.tagName).toBe("BUTTON");
    expect(tile?.innerHTML).toBe("<i>1</i>Arrival");
    expect(Object.fromEntries([...(tile?.attributes ?? [])].map(({ name, value }) => [name, value]))).toEqual({
      // The SDK's own mark, on every one of its buttons.
      "data-slot": "button",
      type: "button", class: "card-tile", style: "opacity: 0.5;", "aria-pressed": "true", "data-scene": "s1", tabindex: "-1",
    });
    expect(send?.innerHTML).toBe("Send");
    expect(send?.hasAttribute("class")).toBe(false);
    expect(send).toMatchObject({ type: "submit", disabled: true });
  });

  it("is seen by its name, and a press of it may cost nothing", async () => {
    const pressed = vi.fn(() => pressingNow()?.limit);
    render(<><BareButton aria-label="Open Arrival" onClick={pressed}><img alt="" /></BareButton><BareButton role="radio" aria-checked={false} onClick={pressed}>Wide</BareButton><BareButton disabled onClick={pressed}>Later</BareButton></>);
    expect(named("Later")).toMatchObject({ disabled: true, actions: [] });
    for (const name of ["Open Arrival", "Wide"]) {
      pressed.mockClear();
      expect(named(name)).toMatchObject({ component: "button", actions: ["press"] });
      expect(await press(name)).toEqual({ isDone: true, says: "Done." });
      expect(pressed).toHaveBeenCalledOnce();
      expect(pressed).toHaveReturnedWith(0);
      expect(pressingNow()).toBeUndefined();
    }
  });

  it("is left to the director when it spends or can't be undone", async () => {
    const onClick = vi.fn();
    render(
      <>
        <BareButton onClick={onClick} {...does("Records the line", { cost: 1875 })}>Record</BareButton>
        <BareButton onClick={onClick} {...does("Records them all", { cost: "unknown" })}>Record all</BareButton>
        <BareButton onClick={onClick} {...does("Signs it off", { isFinal: true })}>Sign off</BareButton>
        <BareButton onClick={onClick} data-agent-confirm="Publishes it">Publish</BareButton>
      </>,
    );
    for (const [name, what] of [["Record", "Records the line"], ["Record all", "Records them all"], ["Sign off", "Signs it off"], ["Publish", "Publishes it"]] as const) {
      expect(await press(named(name)?.ref ?? "")).toEqual({ isDone: false, says: `Only the director can do this: ${what}` });
    }
    expect(onClick).not.toHaveBeenCalled();
  });

  it("can't be reached behind a sheet", async () => {
    const onClick = vi.fn();
    const Page = ({ open }: { open: boolean }) => (
      <>
        <BareButton onClick={onClick}>Behind</BareButton>
        <Dialog open={open} onClose={() => undefined} title="Shoot?" confirm="Shoot" onConfirm={() => undefined}><BareButton onClick={onClick}>In front</BareButton></Dialog>
      </>
    );
    const { rerender } = render(<Page open={false} />);
    const ref = named("Behind")?.ref ?? "";
    expect(ref).not.toBe("");
    rerender(<Page open />);
    expect(named("Behind")).toBeUndefined();
    expect(await press(ref)).toEqual({ isDone: false, says: "That is behind the sheet that is open." });
    expect(onClick).not.toHaveBeenCalled();
    expect((await press(named("In front")?.ref ?? "")).isDone).toBe(true);
    expect(onClick).toHaveBeenCalledOnce();
  });
});
