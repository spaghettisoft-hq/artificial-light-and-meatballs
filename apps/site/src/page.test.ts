import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";

const read = (path: string): string => readFileSync(new URL(path, import.meta.url), "utf8");
const page = read("../index.html");

it("shows the clips that media.json pins, all of them and no other", () => {
  const { files } = JSON.parse(read("../media.json")) as { files: { name: string }[] };
  const shown = [...new Set(Array.from(page.matchAll(/"media\/([^"]+)"/g), ([, name]) => name))].sort();
  assert.deepEqual(files.map(({ name }) => name).sort(), shown);
});

it("shows an entry for a provider with all that an entry needs", () => {
  const entry = JSON.parse(/<code id="entry">([^<]+)</.exec(page)?.[1] ?? "") as Record<string, unknown>;
  const { providers } = JSON.parse(read("../../../providers/registry.json")) as { providers: Record<string, unknown>[] };
  const needed = Object.keys(providers[0] ?? {}).filter((key) => providers.every((one) => key in one));
  assert.ok(needed.length > 5);
  assert.deepEqual(needed.filter((key) => !(key in entry)), []);
});
