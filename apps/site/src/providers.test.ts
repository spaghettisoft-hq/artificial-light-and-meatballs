import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import { it } from "node:test";
import { providersHtml } from "./providers.ts";

type Registry = { providers: { id: string; label: string; billing: { kind: string }; enabledByDefault: boolean }[] };
const registry = JSON.parse(readFileSync(new URL("../../../providers/registry.json", import.meta.url), "utf8")) as Registry;

it("shows everybody who is switched on in this release, once, and nobody else", () => {
  const off = registry.providers.filter(({ enabledByDefault }) => !enabledByDefault);
  const html = providersHtml(registry);
  assert.equal(html.match(/<li>/g)?.length, registry.providers.length - off.length + 1, "all of them, and ALM's own tools");
  for (const { label } of off) assert.ok(!html.includes(label), label);
});

it("takes somebody new without a logo, and their name as text", () => {
  const html = providersHtml({ providers: [...registry.providers, { id: "new", label: "New <Engine> API", billing: { kind: "quoted" } }] });
  assert.match(html, /<b class="letter" aria-hidden="true">N<\/b><span>New &#60;Engine&#62;<\/span>/);
});
