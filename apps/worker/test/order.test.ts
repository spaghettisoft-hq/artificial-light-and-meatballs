// Which file goes to a provider for each thing in a recipe. The library is a list, and each file holds its own name.
import assert from "node:assert/strict";
import { createHash } from "node:crypto";
import { appendFile, mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { basename, join } from "node:path";
import { after, describe, it } from "node:test";
import { FileCache } from "../../../engines/cache.ts";
import type { DataOf, Recipe } from "../../web/src/protocol/index.ts";
import { Files } from "../src/files.ts";
import type { Http } from "../src/http.ts";
import { orderOf, orderWithHashes, ReferenceChangedError, toSend } from "../src/jobs/order.ts";

type Asset = DataOf<"asset">;
type Context = Parameters<typeof orderOf>[0];

const here = await mkdtemp(join(tmpdir(), "alm-order-"));
after(() => rm(here, { recursive: true, force: true }));
/** The hash of a file that holds nothing but this name. */
const names = new Map<string, string>();
function sha(name: string): string {
  const hash = createHash("sha256").update(name).digest("hex");
  names.set(hash, name);
  return hash;
}

const clip: Asset = {
  sha256: sha("original"), name: "walk.mov", mime: "video/quicktime", bytes: 1, media: "video", rights: "cleared", origin: "upload", silentOnly: false, workspace: "studio", tags: [], derived: { proxy: sha("small") },
};
const VIDEO = ["video_references", "video_url", "video_urls", "reference_video_urls"];

/** `asset` is asked each time, so a test can change it while somebody waits. */
function library(asset: (looks: number) => Partial<Asset>, signal = new AbortController().signal) {
  const downloaded: string[] = [];
  let looks = 0;
  const ctx = {
    signal,
    library: { find: async (_kind: string, id: string) => ({ id, data: { ...clip, ...asset(++looks) } }) },
    files: {
      download: async (sha256: string) => {
        const name = names.get(sha256) ?? "";
        downloaded.push(sha256);
        await writeFile(join(here, name), name);
        return join(here, name);
      },
      forget: async () => undefined,
    },
  } as unknown as Context;
  return { ctx, downloaded };
}
const recipe = (roles: Record<string, string>): Recipe => ({ provider: "fal", model: "m", prompt: "Walk", params: { roles }, referenceAssetIds: Object.keys(roles) });

describe("what goes out for a file", () => {
  it("is the original of a clip to follow, by any provider's word for it, and the small copy for any other use", async () => {
    const { ctx } = library(() => ({}));
    for (const role of VIDEO) assert.deepEqual(await toSend(ctx, "a", role), { sha256: sha("original"), mime: "video/quicktime" }, role);
    for (const role of ["start_image", "image_references", "first_frame_url", "last_frame_url", "input_urls", undefined]) assert.deepEqual(await toSend(ctx, "a", role), { sha256: sha("small"), mime: "video/mp4" }, role);
  });

  it("is the shot in 3D just as it was rendered, also before there is a small copy of it", async () => {
    const { ctx } = library(() => ({ origin: "render", mime: "video/mp4", sha256: sha("previs"), derived: {} }));
    for (const role of VIDEO) assert.deepEqual(await toSend(ctx, "a", role), { sha256: sha("previs"), mime: "video/mp4" }, role);
    const { order, hashes } = await orderWithHashes(ctx, recipe({ a: "video_references" }));
    assert.deepEqual([hashes, basename(order.references[0]?.path ?? "")], [{ a: sha("previs") }, "previs"]);
    // Filmed again since the yes, it is another file.
    const again = library(() => ({ origin: "render", sha256: sha("filmed again"), derived: {} }));
    await assert.rejects(orderWithHashes(again.ctx, recipe({ a: "video_references" }), hashes), ReferenceChangedError);
    assert.deepEqual(again.downloaded, []);
  });

  it("is never the original of a silent-only clip, also while its copy is still being made", async () => {
    const { ctx } = library((looks) => ({ silentOnly: true, derived: looks > 1 ? { proxy: sha("silent") } : {} }));
    assert.deepEqual(await toSend(ctx, "a", "video_references"), { sha256: sha("silent"), mime: "video/mp4" });
    // Nobody makes the copy, and it still doesn't fall back to the original.
    const over = new AbortController();
    const never = library(() => ({ silentOnly: true, derived: {} }), over.signal);
    const waiting = toSend(never.ctx, "a", "video_urls");
    setTimeout(() => over.abort(), 50);
    await assert.rejects(waiting, { name: "AbortError" });
  });

  it("is the small copy of a picture and no silent-only sound, whatever the recipe calls them", async () => {
    const picture = library(() => ({ media: "image", mime: "image/jpeg", derived: { proxy: sha("small") } }));
    for (const role of ["start_image", ...VIDEO]) assert.deepEqual(await toSend(picture.ctx, "a", role), { sha256: sha("small"), mime: "image/webp" });
    await assert.rejects(toSend(library(() => ({ media: "audio", silentOnly: true })).ctx, "a", "audio_references"), /can't be sent/);
  });
});

describe("the files a price was for", () => {
  it("come back with the order, and go out again", async () => {
    const { ctx } = library(() => ({}));
    const wanted = recipe({ a: "video_urls", b: "start_image_url" });
    const { order, hashes } = await orderWithHashes(ctx, wanted);
    assert.deepEqual(hashes, { a: sha("original"), b: sha("small") });
    assert.deepEqual(order.references.map(({ assetId, role, path }) => [assetId, role, basename(path)]), [["a", "video_urls", "original"], ["b", "start_image_url", "small"]]);
    assert.deepEqual((await orderWithHashes(ctx, wanted, hashes)).order, order);
    assert.deepEqual(await orderOf(ctx, wanted), order);
  });

  it("stop everything when one of them is another file by now, or was never priced", async () => {
    const wanted = recipe({ a: "video_references" });
    const silent = library(() => ({ silentOnly: true, derived: { proxy: sha("silent") } }));
    await assert.rejects(orderWithHashes(silent.ctx, wanted, { a: sha("original") }), /changed after it was priced, so nothing was sent/);
    const again = library(() => ({ silentOnly: true, derived: { proxy: sha("made again") } }));
    await assert.rejects(orderWithHashes(again.ctx, wanted, { a: sha("silent") }), /changed after it was priced/);
    await assert.rejects(orderWithHashes(library(() => ({})).ctx, wanted, { b: sha("original") }), /changed after it was priced/);
    assert.deepEqual([...silent.downloaded, ...again.downloaded], [], "It isn't even fetched.");
  });

  const changed = (words: RegExp) => (error: unknown) => error instanceof ReferenceChangedError && words.test(error.message);

  it("say that they changed, and not only that something went wrong, however one of them did", async () => {
    const wanted = recipe({ a: "video_references" });
    const silent = library(() => ({ silentOnly: true, derived: { proxy: sha("silent") } }));
    await assert.rejects(orderWithHashes(silent.ctx, wanted, { a: sha("original") }), changed(/changed after it was priced/));
    // Sound that turned silent can't go at all, and that is new too.
    const hushed = library(() => ({ media: "audio", silentOnly: true }));
    await assert.rejects(orderWithHashes(hushed.ctx, recipe({ a: "audio_urls" }), { a: sha("original") }), changed(/changed after it was priced/));
    await assert.rejects(orderWithHashes(hushed.ctx, recipe({ a: "audio_urls" })), (error) => !(error instanceof ReferenceChangedError));
    const gone = library(() => ({}));
    gone.ctx.library.find = async () => undefined;
    await assert.rejects(orderWithHashes(gone.ctx, wanted, { a: sha("original") }), changed(/isn't in the library any more/));
  });

  it("are looked at again once all of them are here, for a price as for a take", async () => {
    const wanted = recipe({ a: "video_urls", b: "start_image_url" });
    for (const frozen of [undefined, { a: sha("original"), b: sha("small") }]) {
      for (const now of [{ silentOnly: true, derived: {} }, { silentOnly: true, derived: { proxy: sha("silent") } }]) {
        // The clip is here already when it turns silent, and the other file is still on its way.
        let isSilent = false;
        const { ctx, downloaded } = library(() => (isSilent ? now : {}));
        const { download } = ctx.files;
        ctx.files.download = async (...args) => {
          const path = await download(...args);
          if (args[0] === sha("small")) isSilent = true;
          return path;
        };
        await assert.rejects(orderWithHashes(ctx, wanted, frozen), changed(/changed while ALM was getting it ready, so nothing was sent/));
        assert.deepEqual(downloaded, [sha("original"), sha("small")]);
      }
    }
  });

  it("changed too when ALM won't hand one out any more, and any other trouble stays what it is", async () => {
    let isSilent = false;
    const { ctx } = library(() => (isSilent ? { silentOnly: true, derived: {} } : {}));
    ctx.files.download = async () => {
      isSilent = true;
      throw new Error("ALM keeps this one to itself.");
    };
    await assert.rejects(orderWithHashes(ctx, recipe({ a: "video_urls" }), { a: sha("original") }), ReferenceChangedError);
    const broken = library(() => ({}));
    broken.ctx.files.download = async () => Promise.reject(new Error("The disk is full."));
    await assert.rejects(orderWithHashes(broken.ctx, recipe({ a: "video_urls" }), { a: sha("original") }), /disk is full/);
  });

  it("are read once more, also when they were on this disk already, for a price as for a take", async () => {
    const bytes = Buffer.from("a clip");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    let fetched = 0;
    const files = new Files({ send: async () => (fetched++, new Response(bytes)) } as unknown as Http, new FileCache(join(here, "cache")));
    const ctx = { ...library(() => ({ sha256, derived: {} })).ctx, files } as Context;
    const wanted = recipe({ a: "video_references" });
    const { order, hashes } = await orderWithHashes(ctx, wanted);
    assert.deepEqual([hashes, fetched], [{ a: sha256 }, 1]);
    const path = order.references[0]?.path ?? "";
    for (const frozen of [hashes, undefined]) {
      await appendFile(path, "and somebody else's bytes");
      await assert.rejects(orderWithHashes(ctx, wanted, frozen), changed(/isn't on this disk the way it was stored/));
      // The spoiled one is gone, so asking again gets the right one.
      assert.deepEqual((await orderWithHashes(ctx, wanted, hashes)).hashes, hashes);
    }
    assert.equal(fetched, 3);
  });
});

it("keeps the name of every kind of clip it fetches, so a provider can tell what it is", async () => {
  const folder = await mkdtemp(join(tmpdir(), "alm-files-"));
  try {
    const bytes = Buffer.from("a clip");
    const sha256 = createHash("sha256").update(bytes).digest("hex");
    const files = new Files({ send: async () => new Response(bytes) } as unknown as Http, new FileCache(folder));
    for (const [mime, extension] of [["video/webm", ".webm"], ["video/mp4", ".mp4"], ["video/quicktime", ".mov"]] as const) {
      const path = await files.download(sha256, mime);
      assert.equal(basename(path), sha256 + extension);
      assert((await readFile(path)).equals(bytes));
    }
  } finally {
    await rm(folder, { recursive: true, force: true });
  }
});
