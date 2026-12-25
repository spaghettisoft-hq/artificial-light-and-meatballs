import { execFileSync } from "node:child_process";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { render } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { Projectionist, type ProjectionistState } from "./Projectionist";

const art = join(process.cwd(), "src/art");
const drawing = join(process.cwd(), "../../brand/mark/build/projectionist.mjs");
const css = readFileSync(join(art, "projectionist.css"), "utf8");
const STATES: ProjectionistState[] = ["idle", "looking", "threading", "projecting", "waiting", "done"];

it("is the drawing that brand/mark makes now, meat and all", () => {
  // Run that script when this fails. It also takes a new picture of the meat when it has to.
  const now = execFileSync(process.execPath, [drawing, "--print"], { encoding: "utf8" });
  expect(readFileSync(join(art, "projectionist-rig.ts"), "utf8")).toBe(now);
});

describe("The Projectionist", () => {
  it.each(STATES)("is only something to look at while %s", (state) => {
    const { container } = render(<Projectionist state={state} />);
    const drawn = container.querySelector("svg");
    expect(drawn?.getAttribute("aria-hidden")).toBe("true");
    expect(drawn?.dataset.state).toBe(state);
    expect(container.querySelectorAll("button, a, input, title, [tabindex], [role]")).toHaveLength(0);
    for (const part of ["reel", "lid", "pupil", "lens", "legs", "shutter", "light"]) expect(drawn?.querySelector(`.pj-${part}`), part).not.toBeNull();
    expect(drawn?.querySelectorAll(".pj-reel")).toHaveLength(2);
    // What Safari would draw again for each frame.
    expect(drawn?.querySelectorAll("filter, mask, [filter]")).toHaveLength(0);
    expect(drawn?.querySelector("image")?.getAttribute("href")).toMatch(/projectionist-meat/);
  });

  it("moves by transform and opacity alone, and by nothing for whoever asked for less motion", () => {
    const frames = [...css.matchAll(/@keyframes[^{]+\{((?:[^{}]*\{[^}]*\})*)/g)].flatMap(([, body = ""]) => [...body.matchAll(/([\w-]+)\s*:/g)].map(([, name]) => name));
    expect(new Set(frames)).toEqual(new Set(["transform"]));
    const transitions = [...css.matchAll(/transition:([^;]+);/g)].flatMap(([, value = ""]) => value.replace(/\([^)]*\)/g, "").split(",").map((each) => each.trim().split(" ")[0]));
    expect(new Set(transitions)).toEqual(new Set(["transform", "opacity"]));
    // The rule for all of the studio's art, which an `!important` here could get past.
    const shared = readFileSync(join(art, "art.css"), "utf8");
    expect(shared).toMatch(/prefers-reduced-motion: reduce\) \{\s*\.alm-art \* \{ animation: none !important; transition: none !important; \}/);
    expect(css).not.toContain("!important");
  });
});
