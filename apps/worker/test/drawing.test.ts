// Who draws a storyboard. One more is an entry in the registry and an adapter, and no job has to know who it is.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { newId } from "../../web/src/protocol/index.ts";
import type { JobContext } from "../src/job.ts";
import { draw } from "../src/jobs/draw.ts";
import { stayingHere } from "../src/providers/local.ts";
import type { Order } from "../src/providers/provider.ts";
import { lendProvider } from "../src/providers/registry.ts";
import { useSecrets } from "../src/providers/secrets.ts";
import type { DrawLimits, MakeAdapter, ProviderEntry } from "../src/providers/types.ts";
import "./quiet.ts";

const folder = await mkdtemp(join(tmpdir(), "alm-drawing-"));
after(() => rm(folder, { recursive: true, force: true }));

const LOCAL: ProviderEntry = {
  id: "paintbox", label: "Paintbox", category: "media", adapter: "paintbox", auth: { kind: "none" }, capabilities: ["draw"], locality: "loopback",
  billing: { kind: "free", unit: "none" }, limits: { concurrent: 1 }, http: { baseUrl: "http://127.0.0.1:9" }, enabledByDefault: true,
};
const PLAN: ProviderEntry = { ...LOCAL, id: "easel", label: "Easel", auth: { kind: "apiKey", slot: "easel" }, locality: "outside", billing: { kind: "subscription", unit: "none" }, http: { baseUrl: "https://example.com" } };

const drawn: { who: string; secret: string | undefined; order: Order; limits: DrawLimits }[] = [];
const paints: MakeAdapter = ({ id, billing }, { secret }) => ({
  id, unit: billing.unit,
  probe: async () => ({ state: "ready", says: "", until: null, checkedAt: "" }),
  draw: async (order, limits) => {
    drawn.push({ who: id, secret, order, limits });
    const path = join(limits.folder, "painted.webp");
    await writeFile(path, "a picture");
    return { path, mime: "image/webp", rights: "cleared", rightsNote: `Painted by ${id}.` };
  },
});

let back: (() => void)[] = [];
beforeEach(() => {
  drawn.length = 0;
  back = [LOCAL, PLAN].map((entry) => lendProvider(entry, paints));
});
afterEach(() => back.forEach((one) => one()));

/** A studio with one approved picture of somebody and one place, and what the job stored in it. */
function studio(confirmed: string[] = []) {
  const stored: { path: string; facts: Record<string, unknown>; note?: unknown }[] = [];
  const set: Record<string, unknown> = { name: "The kitchen" };
  const face = { media: "image", mime: "image/png", sha256: "face", rights: "cleared", derived: { proxy: "small-face" } };
  const ctx = {
    jobId: newId(), projectId: "film", lease: "", folder, drawUntil: 80, signal: new AbortController().signal, confirmedProviders: new Set(confirmed), progress: () => undefined,
    library: { find: async (kind: string, id: string) => (kind === "set" ? { data: set } : id === "face" ? { data: face } : id.startsWith("made-") ? { data: { ...face, origin: "generated" } } : undefined) },
    files: {
      download: async (sha: string) => join(folder, sha),
      upload: async (path: string, facts: Record<string, unknown>) => `made-${stored.push({ path, facts })}`,
    },
    http: { json: async (_: unknown, __: string, { json }: { json: { assetIds: string[] } }) => ({ assetIds: json.assetIds }) },
    writes: {
      edit: async (_: string, { kind, id }: { kind: string; id: string }, __: string, decide: (now: object) => object | undefined) => {
        const patch = decide(kind === "set" ? set : {});
        if (kind === "set") Object.assign(set, patch);
        const one = stored[Number(id.replace("made-", "")) - 1];
        if (one && patch && "rightsNote" in patch) one.note = patch.rightsNote;
        return true;
      },
      signedBy: () => ctx.writes,
    },
  } as unknown as JobContext;
  const ask = (provider: string, params: object = {}) =>
    draw.run(ctx, { shotId: "shot", takeId: "take", recipe: { provider, model: "oil", prompt: "Karen stirs.", params: { roles: { face: "face" }, pictures: ["Karen"], ...params }, referenceAssetIds: ["face"] } });
  return { ask, stored };
}

describe("a storyboard", () => {
  it("is drawn by whoever is in the registry and draws for nothing", async () => {
    const { ask, stored } = studio(["paintbox"]);
    assert.deepEqual(await ask("paintbox", { aspect_ratio: "9:16" }), { assetId: "made-1" });
    const [{ who, order, limits } = assert.fail()] = drawn;
    assert.deepEqual([who, order.recipe.provider, order.recipe.model, limits.until, limits.folder], ["paintbox", "paintbox", "oil", 80, folder]);
    assert.match(order.recipe.prompt, /^Karen stirs\.\n\nPicture 1 is Karen\..*\n\nThe picture is 9:16\.$/s);
    assert.deepEqual(order.references, [{ assetId: "face", role: "face", path: join(folder, "small-face") }]);
    // What the adapter says about its picture is what the library says about the file.
    assert.deepEqual([stored[0]?.path, stored[0]?.facts.mime, stored[0]?.facts.rights, stored[0]?.note], [join(folder, "painted.webp"), "image/webp", "cleared", "Painted by paintbox."]);
  });

  it("gets the rights that the director confirmed for the one who drew it, and for nobody else", async () => {
    const { ask, stored } = studio(["codex"]);
    await ask("paintbox");
    assert.deepEqual([stored[0]?.facts.rights, stored[0]?.note], ["unknown", "Painted by paintbox. Nobody has confirmed that its terms allow a commercial."]);
  });

  it("has its empty place drawn by the same one", async () => {
    const { ask, stored } = studio();
    await stayingHere({}, () => ask("paintbox", { setId: "kitchen", empty: "An empty kitchen." }));
    assert.deepEqual(drawn.map(({ who, order }) => [who, order.recipe.prompt.split("\n")[0]]), [["paintbox", "An empty kitchen."], ["paintbox", "Karen stirs."]]);
    assert.deepEqual(drawn[1]?.order.references.map(({ assetId }) => assetId), ["face", "made-1"]);
    assert.deepEqual(stored[1]?.facts.madeFrom, ["made-1"]);
  });

  it("may be drawn on a plan that takes a key", async () => {
    const forget = useSecrets({ get: async (slot) => `key-for-${slot}` });
    try {
      await studio().ask("easel");
    } finally {
      forget();
    }
    assert.deepEqual(drawn.map(({ who, secret }) => [who, secret]), [["easel", "key-for-easel"]]);
  });

  it("is drawn by nobody who costs money, can't draw or isn't in the registry", async () => {
    const { ask, stored } = studio();
    for (const [provider, name] of [["fal", "fal.ai"], ["higgsfield", "Higgsfield"], ["openai", "OpenAI API"], ["claude", "Claude"], ["ollama", "Ollama"], ["elevenlabs", "ElevenLabs"], ["nobody", "nobody"], ["", ""], ["__proto__", "__proto__"]]) {
      await assert.rejects(async () => ask(provider ?? ""), { name: "JobError", message: `ALM can't draw with ${name}.` });
    }
    assert.deepEqual([drawn, stored], [[], []]);
  });

  it("of a private film is drawn by nobody outside", async () => {
    const { ask, stored } = studio();
    for (const provider of ["codex", "easel"]) await assert.rejects(stayingHere({}, async () => ask(provider)), { name: "JobError", message: /^This has to stay on this computer/ });
    assert.deepEqual([drawn, stored], [[], []]);
    await stayingHere({}, async () => ask("paintbox"));
    assert.equal(drawn.length, 1);
  });
});

describe("somebody who is lent to the registry", () => {
  it("has to follow its rules, and takes nobody's place", () => {
    assert.throws(() => lendProvider({ ...LOCAL, id: "codex" }, paints), /in the registry already/);
    assert.throws(() => lendProvider({ ...LOCAL, id: "other", billing: { kind: "quoted", unit: "usd" } }, paints), /Nothing on this machine costs money/);
  });

  it("is gone afterwards", async () => {
    back.shift()?.();
    await assert.rejects(async () => studio().ask("paintbox"), /can't draw with paintbox/);
  });
});
