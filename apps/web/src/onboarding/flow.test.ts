import { describe, expect, it } from "vitest";
import { type Onboarding, ONBOARDING_STEPS } from "../protocol/settings";
import { begin, type Facts, factsOf, finish, next, reconcile } from "./flow";

const NOTHING: Facts = { hasPicture: false, isChanged: false, scenes: 0, hasTake: false };
const STARTED: Facts = { ...NOTHING, hasPicture: true, scenes: 1 };
const CHANGED: Facts = { ...STARTED, isChanged: true };
const GROWN: Facts = { ...CHANGED, scenes: 3 };
const at = (step: Onboarding["at"], passed: Onboarding["passed"] = []): Onboarding => ({ ...begin("film"), at: step, passed });

describe("going on", () => {
  it("waits for a picture and for a change, and passes over what needs an account", () => {
    let now = begin("film");
    expect(next(now, NOTHING)).toEqual(now);
    now = next(now, STARTED);
    expect(now.at).toBe("change");
    expect(next(now, STARTED)).toEqual(now);
    now = next(now, CHANGED);
    expect([now.at, now.passed]).toEqual(["writer", []]);
    now = next(now, CHANGED);
    expect([now.at, now.passed]).toEqual(["iterate", ["writer"]]);
    now = next(now, CHANGED);
    expect(now.at).toBe("shoot");
    now = next(now, CHANGED);
    expect(now).toEqual({ version: 1, status: "done", at: "shoot", projectId: "film", passed: ["writer", "shoot"] });
  });

  it("passes over nothing that was done", () => {
    expect(next(at("writer"), GROWN).passed).toEqual([]);
    expect(finish(at("shoot"), { ...GROWN, hasTake: true })).toMatchObject({ status: "done", passed: [] });
    expect(finish(at("iterate", ["writer"]), CHANGED)).toMatchObject({ status: "done", at: "iterate", passed: ["writer", "shoot"] });
  });
});

describe("what is there has the last word", () => {
  it("goes back to the first step whose work is missing", () => {
    expect(reconcile(at("iterate", ["writer"]), NOTHING).at).toBe("picture");
    expect(reconcile(at("iterate", ["writer"]), STARTED).at).toBe("change");
    expect(reconcile(at("iterate"), CHANGED).at).toBe("writer");
    expect(reconcile(at("shoot"), GROWN).at).toBe("shoot");
  });

  it("never goes on by itself, and leaves everything but the place alone", () => {
    const all: Facts[] = [NOTHING, STARTED, CHANGED, GROWN, { ...GROWN, hasTake: true }];
    for (const step of ONBOARDING_STEPS) {
      for (const facts of all) {
        for (const passed of [[], ["writer"], ["writer", "shoot"]] as Onboarding["passed"][]) {
          const saved = at(step, passed);
          const now = reconcile(saved, facts);
          expect(ONBOARDING_STEPS.indexOf(now.at)).toBeLessThanOrEqual(ONBOARDING_STEPS.indexOf(step));
          expect({ ...now, at: step }).toEqual(saved);
          expect(reconcile(now, facts)).toEqual(now);
          if (now.at === step) expect(now).toBe(saved);
        }
      }
    }
  });

  it("still treats an untouched legacy v1 starter line as unedited", () => {
    const project = { id: "p1", kind: "project" as const, projectId: null, rev: 1, data: { type: "commercial" as const, title: "My first film", stage: "board" as const, workspace: "studio" as const, fps: 24, aspect: "16:9" as const, archived: false } };
    const asset = { id: "a1", kind: "asset" as const, projectId: null, rev: 1, data: { sha256: "0".repeat(64), name: "starter.webp", mime: "image/webp", media: "image" as const, bytes: 100, workspace: "studio" as const, silentOnly: false, rights: "cleared" as const } };
    const scene = { id: "s1", kind: "scene" as const, projectId: "p1", rev: 1, data: { order: "a0", title: "", status: "open" as const, action: "", sound: "", frameAssetId: "a1" } };
    const beat = { id: "b1", kind: "beat" as const, projectId: "p1", rev: 1, data: { sceneId: "s1", order: "a0", line: "Nobody touched the last meatball.", action: "", advance: { type: "frames" as const, frames: 72 }, gapFrames: 0, alternates: [] } };
    const byId = new Map<string, unknown>([["p1", project], ["a1", asset], ["s1", scene], ["b1", beat]]);
    const reader = {
      get: (_kind: string, id: string | null | undefined) => (id ? byId.get(id) : undefined),
      list: (kind: string) => (kind === "scene" ? [scene] : kind === "beat" ? [beat] : []),
    } as Parameters<typeof factsOf>[0];
    expect(factsOf(reader, "p1")).toEqual({ hasPicture: true, isChanged: false, scenes: 1, hasTake: false });
  });
});
