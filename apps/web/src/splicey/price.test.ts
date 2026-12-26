// @vitest-environment node
import { describe, expect, it } from "vitest";
import type { ScreenMap, Thing } from "../protocol/splicey";
import { type Known, mayPress } from "./price";

const button = (more: Partial<Thing> = {}): Thing => ({ name: "shoot", is: "button", label: "Shoot", press: "Sends 4 shots off", box: [0, 0, 1, 1], ...more });
const screen = (centicredits?: number): ScreenMap => ({ page: "/", title: "", size: [1, 1], things: [button(centicredits === undefined ? {} : { centicredits })] });
const known = (more: Partial<Known> = {}): Known => ({ map: screen(), replies: [], ...more });
const isFine = (...all: Parameters<typeof mayPress>) => mayPress(...all).isFine;

it("lets him press what costs nothing, and gives it nothing to spend", () => {
  expect(mayPress(button(), false, undefined, known())).toEqual({ isFine: true, limit: 0 });
});

it("lets him press what costs only at its own price, which the director had before", () => {
  const shoot = button({ centicredits: 3100 });
  expect(mayPress(shoot, true, { centicredits: 3100 }, known({ map: screen(3100) }))).toEqual({ isFine: true, limit: 3100 });
  expect(mayPress(shoot, true, { centicredits: 3100 }, known({ replies: ["That is about 31 credits. Shall I?"] }))).toEqual({ isFine: true, limit: 3100 });
  // No price, an older one, or one that nobody told the director.
  expect(mayPress(shoot, true, undefined, known({ map: screen(3100) }))).toMatchObject({ isFine: false, centicredits: 3100 });
  expect(mayPress(shoot, true, { centicredits: 3000 }, known({ map: screen(3000) }))).toMatchObject({ isFine: false, centicredits: 3100, says: expect.stringContaining("31 credits now, and not 30 credits") });
  expect(mayPress(shoot, true, { centicredits: 3100 }, known())).toMatchObject({ isFine: false, centicredits: 3100 });
});

it("takes no other number for the price", () => {
  const costs = (centicredits: number, ...replies: string[]) => isFine(button({ centicredits }), true, { centicredits }, known({ replies }));
  expect(costs(3100, "It costs 131 credits.")).toBe(false);
  expect(costs(3100, "It costs 0.31 credits, or 1,31 credits.")).toBe(false);
  expect(costs(1875, "It costs 118.75 credits.")).toBe(false);
  expect(costs(1875, "It costs 118.75 credits, and 18.75 credits for one.")).toBe(true);
  expect(costs(100, "That is 1 credit.")).toBe(true);
  expect(costs(3100, "It has 31 shots.")).toBe(false);
});

it("never presses what costs an unknown amount, or what can't be undone", () => {
  expect(mayPress(button(), true, { centicredits: 3100 }, known({ map: screen(3100) }))).toMatchObject({ isFine: false, says: expect.stringContaining("Ask for the price first") });
  expect(mayPress(button({ isFinal: true }), false, undefined, known())).toMatchObject({ isFine: false, says: expect.stringContaining("Only the director") });
});

describe("in dollars", () => {
  const shoot = button({ centicredits: 123, unit: "usd" });
  const heard = (...replies: string[]) => mayPress(shoot, true, { centicredits: 123, unit: "usd" }, known({ replies }));

  it("says so, and never talks of credits", () => {
    expect(heard("That is $1.23. Shall I?")).toEqual({ isFine: true, limit: 123, unit: "usd" });
    expect(mayPress(shoot, true, undefined, known())).toEqual({ isFine: false, says: "Not pressed. It costs $1.23. Tell the director, and press it with that price when they say yes.", centicredits: 123, unit: "usd" });
    expect(mayPress(button({ centicredits: 123 }), true, undefined, known())).toMatchObject({ says: expect.stringContaining("It costs 1.23 credits.") });
  });

  it("takes the same number of the other for another price", () => {
    expect(mayPress(shoot, true, { centicredits: 123 }, known({ replies: ["1.23 credits, or $1.23."] }))).toMatchObject({ isFine: false, says: expect.stringContaining("$1.23 now, and not 1.23 credits") });
    expect(heard("That is 1.23 credits.").isFine).toBe(false);
    // On the screen it stood in credits.
    expect(mayPress(shoot, true, { centicredits: 123, unit: "usd" }, known({ map: screen(123) })).isFine).toBe(false);
    expect(mayPress(button({ centicredits: 123 }), true, { centicredits: 123 }, known({ replies: ["That is $1.23."] })).isFine).toBe(false);
  });

  it("is never another number that only looks like it", () => {
    for (const reply of ["$11.23", "$1.234", "$1,123.00", "$1.23.4", "1.23"]) expect(heard(reply).isFine, reply).toBe(false);
    const whole = (reply: string) => isFine(button({ centicredits: 3100, unit: "usd" }), true, { centicredits: 3100, unit: "usd" }, known({ replies: [reply] }));
    expect([whole("It is $31."), whole("It is $31, all in."), whole("It is $31.00.")]).toEqual([true, true, true]);
    expect([whole("It is $31.50."), whole("It is $310."), whole("It is $31,000.")]).toEqual([false, false, false]);
  });
});
