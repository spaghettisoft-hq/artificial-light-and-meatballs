// How much of the screen one keystroke touches.
import { act, cleanup, render, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { newId } from "../protocol";
import { Api, Store, StoreProvider } from "../store";
import { FakeStudio } from "../test/studio";
import { App } from "./App";
import { go, projectHref } from "./router";

const renders = vi.hoisted(() => new Map<string, number>());
const counted = vi.hoisted(() => (name: string) => renders.set(name, (renders.get(name) ?? 0) + 1));

vi.mock("./EditableText", async (original) => {
  const real = await original<typeof import("./EditableText")>();
  return {
    ...real,
    EditableText: (props: Parameters<typeof real.EditableText>[0]) => {
      counted(`${props.id}.${props.field}`);
      return real.EditableText(props);
    },
  };
});
vi.mock("../project/TopBar", () => ({ TopBar: () => (counted("project screen"), null) }));

let store: Store | undefined;
afterEach(() => {
  cleanup();
  store?.close();
});

it("renders one line for one keystroke, and not its neighbors, its scene or the project", async () => {
  const studio = new FakeStudio();
  const project = { type: "commercial", title: "The Window", stage: "board", workspace: "studio", fps: 24, aspect: "16:9", archived: false };
  const scene = { title: "A scene", status: "open", action: "", sound: "" };
  const beat = { line: "Hello", action: "", advance: { type: "auto" }, gapFrames: 0, alternates: [] };
  const child = (kind: string, id: string, data: object) => ({ op: "create" as const, kind, id, projectId: "p1", data: { ...data } });
  await studio.write({
    label: "Seed",
    ops: [
      { op: "create", kind: "project", id: "p1", projectId: null, data: project },
      child("scene", "s1", { ...scene, order: "a0" }),
      child("scene", "s2", { ...scene, order: "a1" }),
      child("beat", "b1", { ...beat, sceneId: "s1", order: "a0" }),
      child("beat", "b2", { ...beat, sceneId: "s1", order: "a1" }),
      child("beat", "b3", { ...beat, sceneId: "s2", order: "a0" }),
    ],
  });
  sessionStorage.setItem("alm.launched", "1");
  go(projectHref("p1"));
  const opened = await Store.open({ database: `render-${newId()}`, api: new Api(studio.fetch), pauseMs: 600_000 });
  store = opened;
  opened.start();
  await waitFor(() => expect(opened.hasProject("p1")).toBe(true));
  render(
    <StoreProvider store={opened}>
      <App />
    </StoreProvider>,
  );
  await waitFor(() => expect(renders.has("b3.line")).toBe(true));
  await act(async () => opened.edit("beat", "b1", "line", "Hello t"));

  renders.clear();
  await act(async () => opened.edit("beat", "b1", "line", "Hello th"));
  expect(opened.get("beat", "b1")?.data.line).toBe("Hello th");
  // The speaker beside the words belongs to the same line.
  expect(Object.fromEntries(renders)).toEqual({ "b1.line": 1, "b1.speaker": 1 });
});
