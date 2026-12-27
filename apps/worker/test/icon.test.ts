// The search for a product's icon: what it takes, and what it must never reach. The sites are on this machine.
import assert from "node:assert/strict";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { createServer, type IncomingMessage, type RequestListener, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { FileCache } from "../../../engines/cache.ts";
import { probe } from "../../../engines/media/probe.ts";
import { ffmpeg } from "../../../engines/tool.ts";
import type { Speaker } from "../../../engines/voice/speaker.ts";
import { type DataOf, newId } from "../../web/src/protocol/index.ts";
import { Stacks } from "../src/crew/stacks.ts";
import { Splicey } from "../src/splicey/splicey.ts";
import { type Network, network, reachOf } from "../src/icon/address.ts";
import { readManifest, readPage } from "../src/icon/candidates.ts";
import { findIcon } from "../src/icon/find.ts";
import type { JobContext } from "../src/job.ts";
import { iconJob } from "../src/jobs/icon.ts";
import { Writes } from "../src/writes.ts";
import { openStudio } from "./studio.ts";

const folder = await mkdtemp(join(tmpdir(), "alm-icon-"));
const servers: ReturnType<typeof createServer>[] = [];
after(async () => {
  for (const server of servers) {
    server.closeAllConnections();
    server.close();
  }
  await rm(folder, { recursive: true, force: true });
});

type Pages = Record<string, { type?: string; body?: string | Buffer; to?: string; run?: (response: ServerResponse) => void }>;
type Site = { origin: string; asked: IncomingMessage[]; pages: Pages };

/** A site on the open web is on 127.0.0.1 here, and one on his own network on ::1. */
async function site(host: string, pages: Pages, where: "public" | "private" = "public"): Promise<Site> {
  const asked: IncomingMessage[] = [];
  const answer: RequestListener = (request, response) => {
    asked.push(request);
    const page = pages[request.url ?? ""];
    if (!page) return response.writeHead(404).end();
    if (page.run) return page.run(response);
    if (page.to) return response.writeHead(302, { location: page.to }).end();
    return response.writeHead(200, { "content-type": page.type ?? "text/html" }).end(page.body);
  };
  const server = createServer(answer);
  servers.push(server);
  await new Promise<void>((done) => server.listen(0, where === "public" ? "127.0.0.1" : "::1", done));
  return { origin: `http://${host}:${(server.address() as AddressInfo).port}`, asked, pages };
}

const fake: Network = {
  resolve: async (host) => {
    if (host.endsWith(".open.test")) return [{ address: "127.0.0.1", family: 4 }];
    if (host.endsWith(".home.test")) return [{ address: "::1", family: 6 }];
    if (host === "two.faces.test") return [{ address: "127.0.0.1", family: 4 }, { address: "::1", family: 6 }];
    return [];
  },
  reachOf: (address) => (address === "127.0.0.1" ? "public" : address === "::1" ? "private" : "never"),
};

let count = 0;
async function find(address: string, signal = AbortSignal.timeout(30_000)) {
  const own = await mkdtemp(join(folder, `${(count += 1)}-`));
  return findIcon(new URL(address), { folder: own, signal, network: fake });
}
async function png(color: string, side: number, name = `${color}-${side}.png`): Promise<Buffer> {
  await ffmpeg(["-f", "lavfi", "-i", `color=c=${color}:s=${side}x${side}:d=1`, "-frames:v", "1", join(folder, name)]);
  return readFile(join(folder, name));
}
const [red, blue, green] = [await png("red", 180), await png("blue", 512), await png("green", 32)];
const ico = await png("green", 48, "favicon.ico");
const svg = '<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><rect width="10" height="10" fill="#ff00ff"/></svg>';

/** The color in the middle of what was kept, and how wide it is. */
async function look(found: Awaited<ReturnType<typeof find>>): Promise<{ color: string; width: number }> {
  assert(found, "It found an icon.");
  const { picture } = await probe(found.path);
  const [r = 0, g = 0, b = 0] = await ffmpeg(["-i", found.path, "-vf", "crop=1:1,format=rgb24", "-f", "rawvideo", "-"]);
  const name = r > 200 && b > 200 ? "pink" : r > 200 ? "red" : b > 200 ? "blue" : g > 90 ? "green" : "other";
  return { color: name, width: picture?.width ?? 0 };
}

describe("which icon it takes", () => {
  const all = (links: string): Pages => ({
    "/": { body: `<html><head>${links}</head></html>` },
    "/touch.png": { type: "image/png", body: red },
    "/app.webmanifest": { type: "application/json", body: JSON.stringify({ icons: [{ src: "small.png", sizes: "32x32" }, { src: "big.png", sizes: "512x512" }, { src: "cut.png", sizes: "1024x1024", purpose: "maskable" }] }) },
    "/big.png": { type: "image/png", body: blue },
    "/mark.svg": { type: "image/svg+xml", body: svg },
    "/favicon.ico": { type: "image/x-icon", body: ico },
  });
  const touch = '<link rel="apple-touch-icon" sizes="180x180" href="/touch.png">';
  const manifest = "<link rel=manifest href='/app.webmanifest'>";
  const drawing = '<link type="image/svg+xml" href="mark.svg?v=1&amp;x=2" rel="icon">';

  it("takes what a phone would, then the app's largest, then a drawing, then favicon.ico", async () => {
    const colors: string[] = [];
    for (const links of [drawing + manifest + touch, drawing + manifest, drawing, ""]) {
      const { origin, pages } = await site("a.open.test", all(links));
      pages["/mark.svg?v=1&x=2"] = pages["/mark.svg"] ?? {};
      colors.push((await look(await find(`${origin}/`))).color);
    }
    assert.deepEqual(colors, ["red", "blue", "pink", "green"]);
  });

  it("goes on to the next when one is missing, broken or not a picture", async () => {
    const links = '<link rel="apple-touch-icon" href="/gone.png"><link rel="icon" href="/lies.png"><link rel="icon" href="/mark.svg">';
    const { origin } = await site("a.open.test", { ...all(links), "/lies.png": { type: "image/png", body: "<html>Not found</html>" } });
    assert.equal((await look(await find(origin))).color, "pink");
  });

  it("reads one that is written into the page, and one he pasted the address of", async () => {
    const data = `<link rel="icon" href="data:image/svg+xml,${encodeURIComponent(svg)}">`;
    const { origin } = await site("a.open.test", { "/": { body: data }, "/touch.png": { type: "image/png", body: red } });
    assert.equal((await look(await find(origin))).color, "pink");
    // One that is written wrong makes way for the next.
    const broken = await site("b.open.test", { "/": { body: `<link rel="apple-touch-icon" href="data:image/png;base64,%%%"><link rel="icon" href="/touch.png">` }, "/touch.png": { type: "image/png", body: red } });
    assert.equal((await look(await find(broken.origin))).color, "red");
    const direct = await find(`${origin}/touch.png`);
    assert.equal((await look(direct)).color, "red");
    assert.equal(direct?.url, `${origin}/touch.png`);
  });

  it("finds nothing where there is nothing", async () => {
    const { origin } = await site("a.open.test", { "/": { body: "<title>Plain</title>" } });
    assert.equal(await find(origin), undefined);
  });

  it("never keeps a file as it came: a drawing with a script becomes a picture", async () => {
    const evil = svg.replace("<rect", '<script>fetch("/x")</script><image href="http://a.home.test/secret.png" width="1" height="1"/><rect');
    const { origin, asked } = await site("a.open.test", { "/": { body: '<link rel="icon" href="/evil.svg">' }, "/evil.svg": { type: "image/svg+xml", body: evil } });
    const found = await find(origin);
    assert.equal((await look(found)).color, "pink");
    assert.equal((await readFile(found?.path ?? "")).subarray(1, 4).toString(), "PNG");
    assert.deepEqual(asked.map(({ url }) => url), ["/", "/evil.svg"]);
  });

  it("reads links the way people write them", () => {
    const page = readPage(`<!-- <link rel="icon" href="/old.png"> --><script>'<link rel="icon" href="/js.png">'</script>
      <base href="/assets/"><LINK REL='Shortcut Icon' HREF=a.png sizes="16x16"><link href="b.png" sizes="96x96 32x32" rel="icon" />`, new URL("https://site.test/deep/page"));
    assert.deepEqual(page.others.map(String), ["https://site.test/assets/b.png", "https://site.test/assets/a.png"]);
    assert.deepEqual(readManifest("not json", new URL("https://site.test")), []);
  });
});

describe("what it must never reach", () => {
  it("knows the addresses", () => {
    const of = (reach: string, all: string[]) => assert.deepEqual(all.filter((address) => reachOf(address) !== reach), [], reach);
    of("never", ["127.0.0.1", "127.8.8.8", "0.0.0.0", "169.254.169.254", "224.0.0.1", "255.255.255.255", "::1", "::", "fe80::1", "ff02::1", "::ffff:127.0.0.1", "::ffff:10.0.0.1", "64:ff9b::7f00:1", "2002:7f00:1::", "nonsense"]);
    of("private", ["10.0.0.4", "172.20.1.1", "192.168.1.1", "100.64.0.3", "fd00::1"]);
    of("public", ["1.1.1.1", "172.32.0.1", "100.128.0.1", "2606:4700::1111"]);
  });

  it("refuses this machine under every name it has", async () => {
    for (const address of ["http://127.0.0.1/", "http://localhost/", "http://2130706433/", "http://0x7f.1/", "http://[::1]/", "http://[::ffff:127.0.0.1]/", "http://169.254.169.254/latest/meta-data"]) {
      await assert.rejects(findIcon(new URL(address), { folder, signal: AbortSignal.timeout(5000), network }), { name: "Unreachable" }, address);
    }
  });

  it("reads his own network when he typed it, and follows it out, but never comes back in from the open web", async () => {
    const home = await site("app.home.test", { "/": { body: '<link rel="icon" href="/i.png">' }, "/i.png": { type: "image/png", body: green }, "/secret": { type: "image/png", body: red } }, "private");
    assert.equal((await look(await find(home.origin))).color, "green");

    const open = await site("a.open.test", { "/": { to: `${home.origin}/secret` }, "/page": { body: `<link rel="apple-touch-icon" href="${home.origin}/secret">` }, "/fine": { type: "image/png", body: blue } });
    const before = home.asked.length;
    await assert.rejects(find(`${open.origin}/`), { name: "Unreachable" });
    assert.equal(await find(`${open.origin}/page`), undefined);
    assert.equal(home.asked.length, before, "Nobody asked the app at home.");

    home.pages["/out"] = { to: `${open.origin}/fine` };
    assert.equal((await look(await find(`${home.origin}/out`))).color, "blue");
    home.pages["/around"] = { to: `${open.origin}/` };
    await assert.rejects(find(`${home.origin}/around`), { name: "Unreachable" });
    // A name with one address in each world is not trusted from the open web either.
    open.pages["/both"] = { to: "http://two.faces.test/" };
    await assert.rejects(find(`${open.origin}/both`), { name: "Unreachable" });
  });

  it("only speaks to the web, and tells it nothing", async () => {
    const { origin, asked } = await site("a.open.test", { "/": { to: "file:///etc/passwd" }, "/ok": { type: "image/png", body: red } });
    await assert.rejects(find(origin), { name: "Unreachable" });
    await find(origin.replace("http://", "http://owner:secret@") + "/ok");
    const { headers } = asked.at(-1) ?? {};
    assert.deepEqual([headers?.authorization, headers?.cookie, headers?.referer], [undefined, undefined, undefined]);
    assert(!/alm|owner|spaghetti/i.test(JSON.stringify({ ...headers, host: "" })));
  });

  it("gives up on a huge file, an endless one, a circle and a picture that unpacks into too much", async () => {
    const endless = (response: ServerResponse) => {
      response.writeHead(200, { "content-type": "text/html" });
      const timer = setInterval(() => response.write(Buffer.alloc(256 * 1024, "x")), 1);
      response.once("close", () => clearInterval(timer));
    };
    const slow = (response: ServerResponse) => void response.writeHead(200, { "content-type": "text/html" }).write("<html>");
    const bomb = await png("black", 9000);
    const { origin } = await site("a.open.test", { "/huge": { run: endless }, "/slow": { run: slow }, "/round": { to: "/round" }, "/bomb": { type: "image/png", body: bomb } });
    await assert.rejects(find(`${origin}/huge`), /too large/);
    await assert.rejects(find(`${origin}/round`), /circles/);
    await assert.rejects(find(`${origin}/slow`, AbortSignal.timeout(300)));
    assert.equal(await find(`${origin}/bomb`), undefined);
  });
});

describe("the job", async () => {
  const studio = await openStudio();
  const { api, http, library, files, create, patch } = studio;
  const kit = (more: Partial<DataOf<"brand">> = {}): DataOf<"brand"> => ({ name: "Radio", version: 1, logoAssetIds: [], colors: [], fonts: [], voice: "", claims: [], bannedWords: [], endCards: [], sonicAssetIds: [], ...more });
  /** The studio knows a search from the moment he asked. This worker's own try at it fails, because these sites are on this machine. */
  async function ask(brandId: string, url: string): Promise<string> {
    const id = newId();
    const response = await fetch(`${api}/api/jobs`, { method: "POST", headers: { "x-alm": "1", "content-type": "application/json" }, body: JSON.stringify({ id, type: "icon", projectId: null, input: { brandId, url } }) });
    assert(response.ok, await response.text());
    return id;
  }
  async function run(brandId: string, url: string, asked?: string): Promise<{ assetId: string }> {
    const jobId = asked ?? (await ask(brandId, url));
    const signal = new AbortController().signal;
    const ctx: JobContext = {
      http, library, files, speaker: {} as Speaker, listener: {} as JobContext["listener"], audio: {} as JobContext["audio"], stacks: new Stacks(folder), splicey: new Splicey(folder), sections: new FileCache(join(folder, "sections")), signal, projectId: null, jobId, attempt: 1, lease: "", folder: await mkdtemp(join(folder, "job-")), providers: new Map(), confirmedProviders: new Set(), drawUntil: 80,
      writes: new Writes(library, jobId, { signal }), confirm: async () => undefined, progress: () => undefined, handOver: () => undefined,
    };
    return (await iconJob(fake).run(ctx, { brandId, url })) as { assetId: string };
  }

  it("gives a kit its icon, with where it is from and not for films", async () => {
    const { origin } = await site("a.open.test", { "/": { body: '<link rel="apple-touch-icon" href="/t.png">' }, "/t.png": { type: "image/png", body: red } });
    const { id } = await create("brand", kit(), newId(), null);
    const { assetId } = await run(id, `${origin}/`);
    assert.equal((await library.find("brand", id, null))?.data.iconAssetId, assetId);
    const { data } = (await library.find("asset", assetId, null)) ?? {};
    assert.deepEqual([data?.workspace, data?.rights, data?.sourceUrl, data?.mime], ["studio", "unknown", `${origin}/t.png`, "image/png"]);
    assert.match(data?.rightsNote ?? "", /Not for films/);
  });

  it("leaves a picture he chose while it was looking", async () => {
    await writeFile(join(folder, "his.png"), await png("blue", 64));
    const own = await files.upload(join(folder, "his.png"), { name: "his.png", mime: "image/png", workspace: "studio", projectId: null });
    const made = await create("brand", kit(), newId(), null);
    const { origin } = await site("a.open.test", {
      "/": { run: (response) => void patch(made, { iconAssetId: own }).then(() => response.writeHead(200, { "content-type": "image/png" }).end(red)) },
    });
    await run(made.id, origin);
    assert.equal((await library.find("brand", made.id, null))?.data.iconAssetId, own);
  });

  it("still gives a product its icon when he renames it while ALM looks", async () => {
    const kitNow = await create("brand", kit(), newId(), null);
    const { origin } = await site("a.open.test", {
      "/": { run: (response) => void patch(kitNow, { name: "Radio Two" }).then(() => response.writeHead(200, { "content-type": "image/png" }).end(red)) },
    });
    const { assetId } = await run(kitNow.id, origin);
    const { data } = (await library.find("brand", kitNow.id, null)) ?? {};
    assert.deepEqual([data?.name, data?.iconAssetId], ["Radio Two", assetId]);
  });

  it("gives it to the version of the kit that is the newest by then", async () => {
    const first = await create("brand", kit(), newId(), null);
    const next = newId();
    const { origin } = await site("a.open.test", {
      "/": { run: (response) => void create("brand", kit({ version: 2, productId: first.id, previousId: first.id }), next, null).then(() => response.writeHead(200, { "content-type": "image/png" }).end(red)) },
    });
    const { assetId } = await run(first.id, origin);
    assert.equal((await library.find("brand", next, null))?.data.iconAssetId, assetId);
  });

  it("takes the address he asked for last, whichever answers first", async () => {
    const [slow, quick] = [await site("a.open.test", { "/": { type: "image/png", body: red } }), await site("b.open.test", { "/": { type: "image/png", body: blue } })];
    for (const lastEndsFirst of [true, false]) {
      const { id } = await create("brand", kit(), newId(), null);
      const [first, last] = [await ask(id, slow.origin), await ask(id, quick.origin)];
      const iconOf = async () => (await library.find("brand", id, null))?.data.iconAssetId;
      if (lastEndsFirst) {
        const { assetId } = await run(id, quick.origin, last);
        await run(id, slow.origin, first);
        assert.equal(await iconOf(), assetId);
      } else {
        await run(id, slow.origin, first);
        assert.equal(await iconOf(), undefined, "He has asked for another one already.");
        assert.equal((await run(id, quick.origin, last)).assetId, await iconOf());
      }
      // And one he asks for much later takes the place of what an earlier search found.
      const later = await run(id, slow.origin);
      assert.equal(await iconOf(), later.assetId);
    }
  });

  it("says in one sentence what went wrong", async () => {
    const { id } = await create("brand", kit(), newId(), null);
    const { origin } = await site("a.open.test", { "/": { body: "<title>Plain</title>" } });
    await assert.rejects(run(id, origin), { name: "JobError", message: `There is no icon at ${new URL(origin).host}. Drop a picture here, or paste one.` });
    await assert.rejects(run(id, "http://nowhere.test/"), { name: "JobError", message: "ALM couldn't read nowhere.test. Check the address, or drop a picture here." });
    await assert.rejects(run(id, `${origin}/missing`), { name: "JobError" });
  });

  it("runs in the worker, which refuses this machine", async () => {
    const { id } = await create("brand", kit(), newId(), null);
    const done = await studio.asOwner("icon", { brandId: id, url: api });
    assert.equal(done.status, "failed");
    assert.match(done.error ?? "", /couldn't read 127\.0\.0\.1/);
  });
});
