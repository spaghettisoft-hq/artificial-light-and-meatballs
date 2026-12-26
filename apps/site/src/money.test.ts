import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { billFor, priceOf, usd } from "./money.ts";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const registry: unknown = JSON.parse(read("../../../providers/registry.json"));

it("has a price for the clip that the page talks about, in whole cents as ALM quotes it", () => {
  const { perSecond, clipCents } = priceOf(registry);
  assert.ok(perSecond > 0);
  assert.ok(Number.isInteger(clipCents) && clipCents >= perSecond * 500 && clipCents < perSecond * 500 + 1, `${clipCents}`);
  assert.throws(() => priceOf({ providers: [] }), /has no price/);
});

it("counts both ways to a film of a minute, and the README says the same", () => {
  const { shots, straight, rough, times } = billFor(60, 12, priceOf(registry).clipCents);
  assert.deepEqual([shots, straight.clips, rough.clips], [12, 144, 15]);
  assert.equal(times.toFixed(1), "9.6");
  const readme = read("../../../README.md");
  assert.ok(readme.includes(`| 144 | ${usd(straight.cents)} |`) && readme.includes(`| **15** | **${usd(rough.cents)}** |`), "The table in README.md has other numbers.");
});

it("plans the second takes as the worker does", () => {
  assert.match(read("../../worker/src/shoot/plan.ts"), /const most = Math\.max\(1, Math\.floor\(shots\.length \/ 4\)\);/, "The worker plans them in another way now.");
  assert.deepEqual([15, 20, 60, 90].map((seconds) => billFor(seconds, 1, 118).rough.clips), [4, 5, 15, 22]);
});

it("never says that a rough cut saves clips where it doesn't", () => assert.ok(billFor(60, 1, 118).times < 1));

it("says cents as dollars", () => assert.deepEqual([118, 236, 16992].map(usd), ["$1.18", "$2.36", "$169.92"]));
