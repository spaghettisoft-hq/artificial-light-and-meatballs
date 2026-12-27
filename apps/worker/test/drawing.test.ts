// Who draws a storyboard. One more is an entry in the registry and an adapter, and no job has to know who it is.
import assert from "node:assert/strict";
import { mkdtemp, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, afterEach, beforeEach, describe, it } from "node:test";
import { setTimeout as sleep } from "node:timers/promises";
import { newId } from "../../web/src/protocol/index.ts";
import { type JobContext, Later } from "../src/job.ts";
import { draw } from "../src/jobs/draw.ts";
import { stayingHere } from "../src/providers/local.ts";
import type { Order } from "../src/providers/provider.ts";
import { lendProvider } from "../src/providers/registry.ts";
import { useSecrets } from "../src/providers/secrets.ts";
import type { DrawLimits, MakeAdapter, ProviderEntry } from "../src/providers/types.ts";
import { until } from "./fake-api.ts";
import "./quiet.ts";

const folder = await mkdtemp(join(tmpdir(), "alm-drawing-"));
after(() => rm(folder, { recursive: true, force: true }));

const LOCAL: ProviderEntry = {
  id: "paintbox", label: "Paintbox", category: "media", adapter: "paintbox", auth: { kind: "none" }, capabilities: ["draw"], locality: "loopback",
  billing: { kind: "free", unit: "none" }, limits: { concurrent: 1 }, http: { baseUrl: "http://127.0.0.1:9" }, enabledByDefault: true,
};
const PLAN: ProviderEntry = { ...LOCAL, id: "easel", label: "Easel", auth: { kind: "apiKey", slot: "easel" }, locality: "outside", billing: { kind: "subscription", unit: "none" }, http: { baseUrl: "https://example.com" } };

/** While it is there, whoever paints waits for it. */
let gate: Promise<void> | undefined;
/** How many paint right now, and the most that ever did. */
const painting = { now: 0, most: 0 };
const drawn: { who: string; secret: string | undefined; order: Order; limits: DrawLimits }[] = [];
const paints: MakeAdapter = ({ id, billing }, { secret }) => ({
  id, unit: billing.unit,
  probe: async () => ({ state: "ready", says: "", until: null, checkedAt: "" }),
  draw: async (order, limits) => {
    drawn.push({ who: id, secret, order, limits });
    painting.most = Math.max(painting.most, ++painting.now);
    try {
      await gate;
    } finally {
      painting.now--;
    }
    const path = join(limits.folder, "painted.webp");
    await writeFile(path, "a picture");
    return { path, mime: "image/webp", rights: "cleared", rightsNote: `Painted by ${id}.` };
  },
});

let back: (() => void)[] = [];
beforeEach(() => {
  drawn.length = 0;
  gate = undefined;
  painting.most = 0;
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
  it("rechecks picture permissions before switching to a newly chosen drawer after a limit", async () => {
    let blocked = false;
    const called: string[] = [];
    const limited: MakeAdapter = ({ id, billing }) => ({
      id, unit: billing.unit,
      probe: async () => ({ state: "ready", says: "", until: null, checkedAt: "" }),
      draw: async () => {
        called.push(id);
        blocked = true;
        throw new Later(new Date(Date.now() + 60_000), "Drawing waits.");
      },
    });
    const backup = lendProvider({ ...LOCAL, id: "limited", label: "Limited" }, limited);
    try {
      const face = { media: "image", mime: "image/png", sha256: "face", rights: "cleared", derived: { proxy: "small-face" } };
      const ctx = {
        jobId: newId(), projectId: "film", lease: "", folder, drawUntil: 80, signal: new AbortController().signal, confirmedProviders: new Set(["paintbox"]), progress: () => undefined,
        library: { find: async (_kind: string, id: string) => (id === "face" ? { data: face } : undefined) },
        files: { download: async (sha: string) => join(folder, sha), upload: async () => "made-1" },
        http: {
          json: async (_: unknown, path: string, more?: { json?: { assetIds?: string[] } }) => {
            if (path === "/api/settings") return { settings: { imagesBy: "paintbox" } };
            return { assetIds: blocked ? [] : (more?.json?.assetIds ?? []) };
          },
        },
        writes: { edit: async () => true, signedBy: () => ctx.writes },
      } as unknown as JobContext;
      await assert.rejects(
        draw.run(ctx, { shotId: "shot", takeId: "take", recipe: { provider: "limited", model: "oil", prompt: "Karen stirs.", params: { roles: { face: "face" }, pictures: ["Karen"] }, referenceAssetIds: ["face"] } }),
        { name: "JobError", message: /may not leave ALM any more, so nothing was drawn/ },
      );
      assert.deepEqual(called, ["limited"]);
      assert.deepEqual(drawn, [], "Nothing went out to the fallback provider after the picture was blocked.");
    } finally {
      backup();
    }
  });
});

describe("a still of a set in 3D", () => {
  /** A set whose first still and hero are there. `stays` are the files that may not leave. */
  function set(stays: string[] = []) {
    const uploads: Record<string, unknown>[] = [];
    const asked: string[] = [];
    const file = (id: string, origin: string) => ({ media: "image", mime: "image/png", sha256: id, rights: "cleared", origin, workspace: "studio", derived: { proxy: `small-${id}` } });
    const files: Record<string, object> = { staging: file("staging", "render"), first: file("first", "generated"), hero: file("hero", "generated"), face: file("face", "upload"), radio: file("radio", "upload"), look: file("look", "upload") };
    const takes: Record<string, object> = { "take-1": { status: "ready", assetId: "first" }, "take-2": { status: "picked", assetId: "hero" }, gone: { status: "failed" } };
    const ctx = {
      jobId: newId(), projectId: "film", lease: "", folder, drawUntil: 80, signal: new AbortController().signal, confirmedProviders: new Set(["paintbox"]), progress: () => undefined,
      library: { find: async (kind: string, id: string) => { const data = (kind === "take" ? takes : kind === "asset" ? files : {})[id]; return data && { id, data }; } },
      files: { download: async (sha: string) => join(folder, sha), upload: async (_: string, facts: Record<string, unknown>) => `made-${uploads.push(facts)}` },
      http: { json: async (_: unknown, __: string, { json }: { json: { assetIds: string[] } }) => (asked.push(...json.assetIds), { assetIds: json.assetIds.filter((id) => !stays.includes(id)) }) },
      writes: { edit: async () => true, signedBy: () => ctx.writes },
    } as unknown as JobContext;
    const params = { roles: { staging: "s", face: "f", radio: "p", look: "l" }, pictures: ["Karen"], product: "The radio", look: 1 };
    const ask = (chain: object | undefined, more: object = {}, { shotId = "shot", atOnce = 4 } = {}) => draw.run(ctx, { shotId, takeId: "take", settings: { drawingsAtOnce: atOnce }, recipe: { provider: "paintbox", model: "oil", prompt: "Karen stirs.", params: { ...params, ...(chain && { chain }), ...more }, referenceAssetIds: ["staging", "face", "radio", "look"] } });
    return { ask, uploads, asked, files };
  }
  const keyframe = { frame: 48, mark: "m" };
  const all = { still: 3, keyframe, master: { takeId: "take-1", shows: ["Dave"] }, hero: { takeId: "take-2", shows: ["Mo"] } };
  const shown = () => drawn.map(({ order }) => order.references.map(({ assetId }) => assetId));
  /** What each number in the words is said to be. */
  const said = () => [...(drawn[0]?.order.recipe.prompt ?? "").matchAll(/[Pp]icture (\d+) (?:that comes with this is |is |shows |that comes with this are )([^.:,]{0,40})/g)].map(([, number, what]) => `${number} ${what}`);

  it("goes out with its frame, the first still and the hero before anything else, and its words count them in that order", async () => {
    const { ask, uploads, asked } = set();
    await ask(all);
    assert.deepEqual(shown(), [["staging", "first", "hero", "face", "radio", "look"]]);
    assert.deepEqual(said(), ["1 this very frame as rough 3D staging", "2 the first still of this set", "3 an earlier still of the same film", "4 Karen", "5 The radio", "6 from this studio's finished films"]);
    assert.match(drawn[0]?.order.recipe.prompt ?? "", /It shows Dave as well.*Take from it only Mo:/s);
    assert.deepEqual(uploads[0]?.madeFrom, ["staging", "first", "hero"]);
    assert.deepEqual(asked.slice(-6), ["staging", "first", "hero", "face", "radio", "look"], "All of it was asked about right before it went out.");
  });

  it("begins with only its frame, and with only the first still where nothing is in 3D", async () => {
    await set().ask({ still: 1, keyframe });
    assert.deepEqual(shown(), [["staging", "face", "radio", "look"]]);
    assert.deepEqual(said().slice(0, 3), ["1 this very frame as rough 3D staging", "2 Karen", "3 The radio"]);
    drawn.length = 0;
    await set().ask({ still: 2, master: { takeId: "take-1", shows: [] } }, { roles: { staging: "s", face: "f", radio: "p", look: "l" }, pictures: ["A bowl", "Karen"] });
    assert.deepEqual(shown(), [["first", "staging", "face", "radio", "look"]]);
    assert.deepEqual(said().slice(0, 3), ["1 the first still of this set", "2 A bowl and picture 3 is Karen", "4 The radio"]);
  });

  it("isn’t drawn when its frame or the first still has to stay, and goes without a hero that does", async () => {
    for (const [stays, why] of [["staging", /^Its frame in 3D may not leave ALM/], ["first", /^The first still of this set may not go along/]] as const) await assert.rejects(set([stays]).ask(all), { name: "JobError", message: why });
    await assert.rejects(set().ask({ ...all, master: { takeId: "gone", shows: [] } }), { name: "JobError", message: /^The first still of this set isn't there/ });
    assert.equal(drawn.length, 0, "Nothing went out.");
    await set(["hero"]).ask(all);
    assert.deepEqual(shown(), [["staging", "first", "face", "radio", "look"]]);
    assert.deepEqual(said().slice(1, 3), ["2 the first still of this set", "3 Karen"]);
  });

  /** Another drawing has the only place, and this one waits for it with all of its pictures ready. */
  async function whileItWaits(stays: string[], blocks: string): Promise<{ after: Promise<unknown>; uploads: Record<string, unknown>[] }> {
    const { promise, resolve } = Promise.withResolvers<void>();
    gate = promise;
    const first = set().ask({ still: 1, keyframe }, {}, { shotId: "elsewhere", atOnce: 1 });
    await until(() => drawn.length === 1, "the one before it");
    const { ask, asked, uploads } = set(stays);
    const after = ask(all, {}, { atOnce: 1 });
    after.catch(() => undefined);
    await until(() => asked.includes("hero"), "its pictures");
    await sleep(50);
    assert.equal(drawn.length, 1, "It is still waiting.");
    stays.push(blocks);
    resolve();
    await first;
    return { after, uploads };
  }

  it("never sends a picture that he blocked while it waited for its turn", async () => {
    for (const blocks of ["staging", "first", "face"]) {
      const { after } = await whileItWaits([], blocks);
      await assert.rejects(after, { name: "JobError", message: /may not leave ALM any more, so nothing was drawn/ }, blocks);
      assert.equal(drawn.length, 1, `Nothing went out with ${blocks}.`);
      drawn.length = 0;
    }
    // It can do without the hero, and then every number after it is another one.
    const { after, uploads } = await whileItWaits([], "hero");
    await after;
    drawn.shift();
    assert.deepEqual(shown(), [["staging", "first", "face", "radio", "look"]]);
    assert.deepEqual(said(), ["1 this very frame as rough 3D staging", "2 the first still of this set", "3 Karen", "4 The radio", "5 from this studio's finished films"]);
    assert.doesNotMatch(drawn[0]?.order.recipe.prompt ?? "", /Mo:/);
    assert.deepEqual(uploads[0]?.madeFrom, ["staging", "first"]);
  });

  it("is drawn alone in its place, whoever asked for another one there, and next to one of another place", async () => {
    const { promise, resolve } = Promise.withResolvers<void>();
    gate = promise;
    const { ask } = set();
    const kitchen = { setId: "kitchen" };
    // Two pages that know nothing of each other, with shots of two scenes in one place.
    const two = [ask({ ...all, still: 2 }, kitchen, { shotId: "a" }), ask({ ...all, still: 3 }, kitchen, { shotId: "b" })];
    const other = ask({ still: 1, keyframe }, { setId: "porch" }, { shotId: "c" });
    await until(() => drawn.length === 2, "one of each place");
    await sleep(100);
    assert.equal(drawn.length, 2, "The other one of the kitchen waits.");
    resolve();
    await Promise.all([...two, other]);
    assert.deepEqual([drawn.length, painting.most], [3, 2]);
    // One that fails, or is stopped while it waits, keeps nobody waiting.
    gate = Promise.reject(new Error("It broke."));
    gate.catch(() => undefined);
    const broken = ask({ ...all, still: 2 }, kitchen, { shotId: "a" });
    await assert.rejects(broken);
    gate = undefined;
    await ask({ ...all, still: 3 }, kitchen, { shotId: "b" });
  });

  it("is as private, and as free, as everything it was made from", async () => {
    const { ask, uploads, files } = set();
    Object.assign(files.first ?? {}, { workspace: "private", rights: "temp" });
    await ask(all);
    assert.deepEqual([uploads[0]?.workspace, uploads[0]?.rights], ["private", "temp"]);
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
