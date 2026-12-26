// @vitest-environment node
import { readdirSync, readFileSync } from "node:fs";
import { join, sep } from "node:path";
import { expect, it } from "vitest";

const src = join(process.cwd(), "src");

// An agent can't see a raw button, and `does` can't keep one from it. Use BareButton from ui/Button instead.
it("leaves every raw button to src/ui", () => {
  const files = readdirSync(src, { recursive: true, encoding: "utf8" })
    .filter((path) => path.endsWith(".tsx") && !path.includes(".test.") && path.split(sep)[0] !== "ui");
  expect(files.length).toBeGreaterThan(100);
  const raw = files.flatMap((path) => {
    const text = readFileSync(join(src, path), "utf8");
    // The whole file at once, because a tag's name may be the last thing on its line.
    return [...text.matchAll(/<button\b/g)].map(({ index }) => `${path}:${text.slice(0, index).split("\n").length}`);
  });
  expect(raw).toEqual([]);
});
