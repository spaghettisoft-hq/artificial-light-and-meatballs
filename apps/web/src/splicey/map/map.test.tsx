import { cleanup, render } from "@testing-library/react";
import { afterEach, beforeEach, expect, it, vi } from "vitest";
import type { Mark } from "../../cards/note";
import type { StripController } from "../../player/strip/controller";
import { strips } from "../../player/strip/known";
import { type ScreenMap, screenMap } from "../../protocol/splicey";
import { registerCommands } from "../../shell/commands";
import { go } from "../../shell/router";
import type { Store } from "../../store";
import { timesOf } from "../../story/read";
import { openFilm, PROJECT } from "../../test/film";
import { does, is, opens } from "../../ui/is";
import { lookAround } from ".";
import { Names } from "./names";

let store: Store;

beforeEach(async () => {
  const beats = (scene: string) => [1, 2, 3].map((n) => ({ id: `${scene}-${n}`, speaker: "Gail", line: `Line ${n}.`, advance: { type: "frames" as const, frames: 48 } }));
  ({ store } = await openFilm([{ id: "s1", title: "The couch", action: "Gail waves.", beats: beats("s1") }, { id: "s2", title: "The sun", beats: beats("s2") }]));
  go(`/p/${PROJECT}/rough-cut`);
  vi.spyOn(window, "innerWidth", "get").mockReturnValue(1000);
  vi.spyOn(window, "innerHeight", "get").mockReturnValue(500);
  // There is no layout here, so each thing says where it is.
  vi.spyOn(Element.prototype, "getBoundingClientRect").mockImplementation(function (this: Element) {
    const [x = 0, y = 0, w = 0, h = 0] = this.getAttribute("data-at")?.split(",").map(Number) ?? [];
    return new DOMRect(x, y, w, h);
  });
});
afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  store.close();
  go("/");
});

const mark = (shape: Mark["shape"], x: number, y: number, w: number, h: number, from: [number, number] = [x, y]): Mark => ({ id: "m", at: 1, shape, points: [[from[0] / 1000, from[1] / 500]], box: { x: x / 1000, y: y / 500, w: w / 1000, h: h / 500 } });
const thing = (map: ScreenMap, name: string) => map.things.find((each) => each.name === name);

it("has what the page says it is, how it stands and what a press does", () => {
  render(
    <main>
      <article {...is("scene", "s1")} data-selected="" data-at="0,0,400,400">
        <button type="button" {...is("drawing", "s1")} {...does("Opens scene 1 on the stage")} data-at="0,0,400,200" />
        <div {...is("line", "s1-1")} data-at="0,200,400,50" />
        <span {...is("field", "s1", "scene.action")} data-at="0,260,400,30"><textarea aria-label="Scene action" defaultValue="Gail waves twice." data-at="0,260,400,30" /></span>
      </article>
      <button type="button" {...does("Sends the 4 shots off", { cost: 1875 })} data-at="500,0,100,30">Shoot 4<kbd>S</kbd></button>
      <button type="button" {...does("Sends all of them off. It costs credits", { cost: "unknown" })} data-at="500,40,100,30">Shoot all</button>
      <button type="button" disabled data-at="500,80,100,30">Wait</button>
      <button type="button" {...does("Signs it off", { isFinal: true })} data-at="500,120,100,30">Sign</button>
      <button type="button" data-at="500,900,100,30">Below the window</button>
      <div inert><button type="button" data-at="500,160,100,30">Behind it</button></div>
      <div className="splicey"><button type="button" data-at="500,200,100,30">His own</button></div>
    </main>,
  );
  const { map } = lookAround(store);
  expect(screenMap.parse(map)).toEqual(map);
  expect(map).toMatchObject({ projectId: PROJECT, size: [1000, 500], title: "Rough Cut of the film “The Window”. It has 2 scenes." });
  expect(thing(map, "scene1")).toMatchObject({ is: "scene", id: "s1", label: "1 of 2: The couch", state: "open, chosen", time: { from: 0, to: 6 }, rev: 1 });
  expect(thing(map, "picture1")).toMatchObject({ is: "picture", state: "no picture yet", press: "Opens scene 1 on the stage" });
  expect(thing(map, "line1")).toMatchObject({ label: "Gail: “Line 1.”", time: { from: 0, to: 2 }, box: [0, 200, 400, 50] });
  // What is in the field, and not what is saved.
  expect(thing(map, "action")).toMatchObject({ is: "field action", label: "Scene action: “Gail waves twice.”", takes: "text" });
  expect(thing(map, "shoot-4")).toMatchObject({ label: "Shoot 4", press: "Sends the 4 shots off", centicredits: 1875 });
  expect(thing(map, "shoot-all")).not.toHaveProperty("centicredits");
  expect(thing(map, "wait")).not.toHaveProperty("press");
  expect(thing(map, "sign")?.isFinal).toBe(true);
  expect(map.things.map(({ label }) => label).filter((label) => /Below|Behind|His own/.test(label ?? ""))).toEqual([]);
});

it("has the button that is the thing itself only once, and finds it for a press", () => {
  render(<figure {...is("scene", "s1")} data-at="0,0,100,100"><button type="button" {...opens("Opens it large")} data-at="0,0,100,80">Look at it</button></figure>);
  const { map, seen } = lookAround(store);
  expect(map.things.filter(({ is: what }) => what !== "command")).toHaveLength(1);
  expect(thing(map, "scene1")?.press).toBe("Opens it large");
  expect(seen.get("scene1")?.press?.textContent).toBe("Look at it");
});

it("gives two that say the same their own names, and keeps them", () => {
  const page = (order: string[]) => <>{order.map((id) => <div key={id} {...is("scene", id)} data-at="0,0,100,100"><button type="button" data-at="0,0,10,10">More</button></div>)}<button type="button" data-at="0,0,10,10">Go</button><button type="button" data-at="20,0,10,10">Go</button></>;
  const { rerender } = render(page(["s1", "s2"]));
  const names = () => lookAround(store).map.things.filter(({ is: what }) => what === "button").map(({ name }) => name);
  expect(names()).toEqual(["scene1-more", "scene2-more", "go", "go-2"]);
  rerender(page(["s2", "s1"]));
  expect(names()).toEqual(["scene2-more", "scene1-more", "go", "go-2"]);
  const all = new Names();
  expect([all.of("a", "line1"), all.of("b", "line1"), all.of("a", "line9")]).toEqual(["line1", "line1-2", "line1"]);
});

it("adds what can be done without a button, but not under a sheet", () => {
  const stop = registerCommands([{ id: "redo", title: "Redo", group: "Studio", run: () => undefined }, { id: "more", title: "Shoot more", group: "Studio", spends: true, run: () => undefined }, { id: "step", title: "One frame", group: "Studio", keyOnly: true, run: () => undefined }]);
  const { rerender } = render(<button type="button" data-at="0,0,10,10">Redo</button>);
  const commands = () => lookAround(store).map.things.filter(({ is: what }) => what === "command").map(({ press }) => press);
  expect(commands()).toEqual(["Shoot more. It costs money"]);
  rerender(<dialog open><button type="button" data-at="0,0,10,10">Cancel</button></dialog>);
  vi.spyOn(Element.prototype, "matches").mockReturnValueOnce(true);
  expect(commands()).toEqual([]);
  stop();
});

it("knows what a mark is about", () => {
  render(
    <>
      <div {...is("scene", "s1")} data-at="0,0,400,400">
        <div {...is("line", "s1-1")} data-at="10,200,300,40" />
        <div {...is("line", "s1-2")} data-at="10,250,300,40" />
        <div {...is("drawing", "s1")} data-at="0,0,400,180" />
      </div>
      <div {...is("scene", "s2")} data-at="500,0,400,400" />
    </>,
  );
  const on = (each: Mark) => lookAround(store, [each]).marks[0]?.on.map(({ name, part }) => (part ? `${name}: ${part}` : name));
  expect(on(mark("circle", 5, 195, 310, 50))?.[0]).toBe("line1");
  // All of a scene is the scene, and not its lines one by one.
  expect(on(mark("circle", 480, 0, 440, 420))).toEqual(["scene2"]);
  expect(on(mark("circle", 300, 10, 90, 60))).toEqual(["picture1: the upper right of it"]);
  // From the second line to the other scene.
  expect(on(mark("arrow", 690, 190, 20, 20, [100, 270]))).toEqual(["scene2: it points to the middle of it", "line2: it begins at the left of it"]);
});

it("reads seconds, lines and scenes off the timeline, the likeliest first", () => {
  const { container } = render(<div className="alm-strip" data-at="100,400,720,100" />);
  const { scenes, beats } = timesOf(store, PROJECT);
  const spans = (all: ReadonlyMap<string, { at: number; frames: number }>) => [...all].map(([id, span], index) => ({ id, number: index + 1, ...span }));
  // 288 frames on 720 pixels.
  strips.set(container.querySelector(".alm-strip")!, { shown: { film: { id: PROJECT, fps: 24, frames: 288, scenes: spans(scenes), beats: spans(beats) }, frame: 60, toFrame: (x: number) => x / 2.5 } } as unknown as StripController);
  const { map, marks } = lookAround(store, [mark("circle", 340, 410, 240, 80)]);
  expect(map.at).toBe(2.5);
  expect(marks[0]?.on).toEqual([
    { name: "timeline", time: { from: 4, to: 8 } },
    { name: "line3", time: { from: 4, to: 6 } },
    { name: "line4", time: { from: 6, to: 8 } },
    { name: "scene1", part: "the last 2 s of it", time: { from: 4, to: 6 } },
    { name: "scene2", part: "the first 2 s of it", time: { from: 6, to: 8 } },
  ]);
  // Nothing on the page but the strip shows them.
  expect(thing(map, "line4")).toMatchObject({ id: "s2-1", label: "Gail: “Line 1.”", box: [460, 400, 120, 100] });
});

it("stays small enough for the server, and never leaves out what is marked", () => {
  render(<>{Array.from({ length: 260 }, (_, index) => <button key={index} type="button" data-at={index === 259 ? "300,300,50,50" : "0,0,10,10"}>{`Button ${index}`}</button>)}</>);
  const { map } = lookAround(store, [mark("circle", 295, 295, 60, 60)]);
  expect(map.things).toHaveLength(200);
  expect(thing(map, "button-259")).toBeTruthy();
});

/** A list that shows 200 pixels of what is in it. */
const List = ({ children }: { children: React.ReactNode }) => <div data-testid="list" style={{ overflowY: "auto" }} data-at="0,100,300,200">{children}</div>;
const scrolls = () => {
  vi.spyOn(Element.prototype, "scrollHeight", "get").mockImplementation(function (this: Element) { return this.matches("[data-testid=list]") ? 900 : 0; });
  vi.spyOn(Element.prototype, "clientHeight", "get").mockImplementation(function (this: Element) { return this.matches("[data-testid=list]") ? 200 : 0; });
};

it("knows what is further down in a list, and brings it on the screen", () => {
  scrolls();
  const { container } = render(<List><div {...is("scene", "s1")} data-at="0,120,300,80" /><div {...is("scene", "s2")} data-selected="" data-at="0,620,300,80"><div {...is("line", "s2-1")} data-at="0,630,300,20" /></div></List>);
  const { map, seen } = lookAround(store);
  expect(thing(map, "scene1")?.state).toBe("open");
  expect(thing(map, "scene2")).toMatchObject({ id: "s2", state: "out of view, further down, open, chosen", press: expect.stringContaining("Brings it on the screen") });
  // The scene, and not each of its lines.
  expect(map.things.filter(({ is: what }) => what === "line")).toEqual([]);
  const scroll = vi.fn();
  container.querySelector<HTMLElement>("[data-selected]")!.scrollIntoView = scroll;
  seen.get("scene2")?.act?.();
  expect(scroll).toHaveBeenCalled();
});

it("loses nothing at the edge of a list", () => {
  scrolls();
  const states = (y: number) => {
    const { unmount } = render(<List><div {...is("scene", "s1")} data-at={`0,${y},300,80`} /></List>);
    const { state } = thing(lookAround(store).map, "scene1") ?? {};
    unmount();
    return state;
  };
  // The list shows what is between 100 and 300.
  expect([225, 292, 297, 299, 340].map(states)).toEqual(["open", "out of view, further down, open", "out of view, further down, open", "out of view, further down, open", "out of view, further down, open"]);
  expect([95, 60, 25, 22, -50].map(states)).toEqual(["open", "open", "out of view, further up, open", "out of view, further up, open", "out of view, further up, open"]);
});
