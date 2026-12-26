import assert from "node:assert/strict";
import { chmod, mkdtemp, readFile, rm, stat, writeFile } from "node:fs/promises";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { type Call, elevenlabs } from "../src/providers/elevenlabs.ts";
import { type AccountJob, refundOf, spentOn, type Transaction, transactions } from "../src/providers/higgsfield/charge.ts";
import { type Cli, CliError, higgsfieldCli } from "../src/providers/higgsfield/cli.ts";
import { higgsfield } from "../src/providers/higgsfield/higgsfield.ts";
import { orderArgs } from "../src/providers/higgsfield/order.ts";
import { NotSent, type Order, type Provider, type Standing, toCenticredits } from "../src/providers/provider.ts";
import { holdTheClock, until } from "./fake-api.ts";
import { fakeProvider } from "./fake-provider.ts";
import "./quiet.ts";

const folder = await mkdtemp(join(tmpdir(), "alm-providers-"));
const files = createServer((_request, response) => response.writeHead(200, { "content-type": "video/mp4" }).end("a clip"));
await new Promise<void>((resolve) => files.listen(0, "127.0.0.1", resolve));
after(async () => {
  files.close();
  await rm(folder, { recursive: true, force: true });
});
const notOnWindows = process.platform === "win32" && "Windows can't run the scripts that stand in for the CLI.";
const never = new AbortController().signal;

const order = (prompt: string, more: Partial<Order["recipe"]> = {}, references: Order["references"] = []): Order => ({
  recipe: { provider: "x", model: "kling4_0", prompt, params: { duration: 3 }, referenceAssetIds: [], ...more },
  references,
});

type Subject = {
  provider: Provider;
  calls: () => number;
  /** An order for each way it can go. One that is missing can't happen there. */
  orders: { good: Order; refused?: Order; lost: Order; refunded?: Order };
  price: number;
};

/** Answers in the shape the CLI gives them. Every id, date, amount, prompt and link is made up. `create` is the exception: see below. */
async function recorded(name: string): Promise<unknown> {
  return JSON.parse(await readFile(new URL(`./recorded/higgsfield/${name}.json`, import.meta.url), "utf8"));
}
const GOOD = "00000000-0000-4000-8000-00000000000a";
const REFUSED_LATER = "00000000-0000-4000-8000-00000000000b";

function playback(sent: string[][], create: (id: string) => unknown = (id) => [id]): Cli {
  return async (args) => {
    sent.push([...args]);
    const [group, action, target] = args;
    const prompt = args[args.indexOf("--prompt") + 1] ?? "";
    if (group === "upload") return recorded("upload");
    if (group === "account") return recorded("transactions");
    if (action === "cost") return recorded("cost");
    if (action === "list") return recorded("list");
    if (action === "get" && target === REFUSED_LATER) return recorded("job-refused");
    if (action === "get") return { ...((await recorded("job-completed")) as object), result_url: `http://127.0.0.1:${(files.address() as AddressInfo).port}/clip.mp4` };
    if (prompt === "refused") throw new CliError("higgsfield stopped with 4: Error: Unknown params: bogus", "");
    if (prompt === "lost") throw new CliError("higgsfield stopped with 1: Error: Post https://…: EOF", "");
    // Nobody has seen what `create` prints without `--wait`. The CLI's guide only says "you get the job IDs".
    return create(prompt === "refunded" ? REFUSED_LATER : GOOD);
  };
}

function overHiggsfield(): Subject {
  const sent: string[][] = [];
  return {
    provider: higgsfield({ cli: playback(sent) }),
    calls: () => sent.filter(([group, action]) => group === "generate" && action === "create").length,
    orders: { good: order("good"), refused: order("refused"), lost: order("lost"), refunded: order("refunded") },
    price: 1875,
  };
}

/** The shapes ElevenLabs' tools return, from their published types. No line was bought. */
function overElevenLabs({ used = 0, tier = "free" } = {}): Subject {
  let calls = 0;
  const said: { id: string; text: string }[] = [];
  const item = ({ id, text }: { id: string; text: string }) => ({
    history_item_id: id, date_unix: Date.now() / 1000, voice_id: "v", text, character_count_change_from: used, character_count_change_to: used + text.length,
  });
  const call: Call = async (tool, input) => {
    if (tool === "user.getUserSubscriptionInfo") return { tier, character_count: used, character_limit: 10_000 };
    if (tool === "textToSpeech.textToSpeechFull") {
      calls++;
      const { text } = (input as { body: { text: string } }).body;
      if (text === "lost") throw new Error("The connection dropped.");
      said.push({ id: `item-${said.length}`, text });
      return {};
    }
    if (tool === "speechHistory.getSpeechHistory") return { history: said.map(item) };
    if (tool === "speechHistory.getSpeechHistoryItemById") return item(said.find(({ id }) => id === (input as { path: { history_item_id: string } }).path.history_item_id) ?? { id: "", text: "" });
    return { base64: Buffer.from("a voice").toString("base64"), contentType: "audio/mpeg" };
  };
  const line = (text: string) => order(text, { model: "eleven_multilingual_v2", params: { voice_id: "v" } });
  return {
    provider: elevenlabs({ call, mostCharacters: 10_000 }),
    calls: () => calls,
    // It has no filter that takes a line first and refuses it later, so nothing is ever refunded.
    orders: { good: line("nobody"), lost: line("lost"), refused: order("nobody", { params: {} }) },
    price: 600,
  };
}

function overNobody(): Subject {
  let calls = 0;
  const provider = fakeProvider({ folder: join(folder, "fake"), seconds: 0.1, at: (moment) => void (moment === "asked" && calls++) });
  return {
    provider,
    calls: () => calls,
    orders: { good: order("good"), refused: order("[refuse]"), lost: order("[lost]"), refunded: order("[nsfw]") },
    price: 450,
  };
}

const finish = ({ poll }: Provider, id: string): Promise<Exclude<Standing, { state: "running" }>> =>
  until(async () => {
    const now = await poll(id, never);
    return now.state !== "running" && now;
  }, "the provider");

for (const [name, open] of [["higgsfield", overHiggsfield], ["elevenlabs", overElevenLabs], ["the fake one", overNobody]] as const) {
  describe(`what every provider promises: ${name}`, () => {
    it("quotes without starting anything", async () => {
      const { provider, orders, price, calls } = open();
      assert.equal(await provider.quote(orders.good, never), price);
      assert.equal(calls(), 0);
    });

    it("takes a job once, says what it cost, and hands over the file", async () => {
      const { provider, orders, price, calls } = open();
      const id = await provider.submit(orders.good);
      assert.equal(calls(), 1);
      assert.deepEqual(await finish(provider, id), { state: "succeeded", chargedCenticredits: price });
      const made = await provider.fetch(id, folder, never);
      assert((await stat(made.path)).size > 0);
      assert.match(made.mime, /^(video|audio)\//);
      assert(made.rightsNote);
      assert.equal(await provider.cancel(id), false);
    });

    it("says so when it certainly took nothing", async () => {
      const { provider, orders } = open();
      assert(orders.refused);
      await assert.rejects(provider.submit(orders.refused), (error) => error instanceof NotSent && /^[A-Z].*\.$/.test(error.message));
    });

    it("doesn't pretend to know when the answer is lost", async () => {
      const { provider, orders } = open();
      await assert.rejects(provider.submit(orders.lost), (error) => !(error instanceof NotSent));
    });

    it("counts a refund as nothing spent", { skip: open().orders.refunded ? false : "It never refunds." }, async () => {
      const { provider, orders } = open();
      assert(orders.refunded);
      const end = await finish(provider, await provider.submit(orders.refunded));
      assert.deepEqual([end.state, end.chargedCenticredits], ["refunded", 0]);
      assert.match("why" in end ? end.why : "", /refused this one.*gave the credits back/i);
    });
  });
}

describe("higgsfield's charges", () => {
  const at = (seconds: number): string => new Date(Date.parse("2026-12-21T10:00:00Z") + seconds * 1000).toISOString();
  const job = (id: string, seconds: number, status = "completed", display_name = "Kling 4.0"): AccountJob => ({ id, created_at: at(seconds), display_name, status });
  const spend = (seconds: number, credits: number, display_name = "Kling 4.0"): Transaction => ({ action: "spend", created_at: at(seconds), credits: -credits, display_name });
  const refund = (seconds: number, credits: number): Transaction => ({ action: "refund", created_at: at(seconds), credits, display_name: "Kling 4.0" });
  const ours = job("ours", 0);

  it("never gets one wrong in a long history, and finds every job that stands alone", async () => {
    const { items } = transactions.parse(await recorded("transactions"));
    const jobs = (await recorded("list")) as AccountJob[];
    const covered = jobs.filter(({ created_at }) => created_at > (items.at(-1)?.created_at ?? ""));
    const isAlone = (one: AccountJob) => covered.every((other) => other === one || other.display_name !== one.display_name || Math.abs(Date.parse(other.created_at) - Date.parse(one.created_at)) > 6_000);
    const alone = covered.filter(isAlone);
    assert(alone.length >= 10);
    for (const one of alone) assert(spentOn(one, covered, items) !== undefined, one.created_at);
  });

  it("ignores other models and other moments", () => {
    const others = [spend(0.2, 2, "GPT Image 2.6"), spend(-0.1, 40), spend(60, 40)];
    assert.equal(spentOn(ours, [ours], others), undefined);
    assert.equal(spentOn(ours, [ours], [...others, spend(0.05, 18.75)]), 1875);
  });

  it("gives two jobs a second apart their own charge, or none", () => {
    const theirs = job("theirs", 1);
    // Only one way round: the first charge came before the second job existed.
    const clear = [spend(0.05, 18.75), spend(1.05, 37.5)];
    assert.deepEqual([spentOn(ours, [ours, theirs], clear), spentOn(theirs, [ours, theirs], clear)], [1875, 3750]);
    // Both charges came after both jobs, so either could be either's.
    const mixed = [spend(1.05, 37.5), spend(1.3, 18.75)];
    assert.deepEqual([spentOn(ours, [ours, theirs], mixed), spentOn(theirs, [ours, theirs], mixed)], [undefined, undefined]);
    // The other job's charge is all there is so far.
    assert.deepEqual([spentOn(ours, [ours, theirs], [spend(1.05, 37.5)]), spentOn(theirs, [ours, theirs], [spend(1.05, 37.5)])], [undefined, undefined]);
  });

  it("believes no pair until all of them pair up", () => {
    // Two jobs have only the last charge between them, so whatever looks certain about it isn't.
    const jobs = [job("a", 0), job("b", 4), job("c", 4.5)];
    const charges = [spend(0.2, 10), spend(0.4, 20), spend(4.8, 30)];
    for (const one of jobs) assert.equal(spentOn(one, jobs, charges), undefined, one.id);
  });

  it("won't clear a failure with a refund whose job the account's list no longer shows", async () => {
    const failed = { ...job("ours", 7_200, "nsfw"), result_url: null };
    const between = Array.from({ length: 99 }, (_, index) => job(`filler${index}`, 7_100 - index * 10, "completed", "GPT Image 2.6"));
    const money = [refund(7_260, 18.75), { ...spend(7_200.05, 18.75) }, spend(0.05, 18.75)];
    const cli = (hidden: AccountJob[]): Cli => async ([group, action]) =>
      group === "account" ? { items: money, cursor: null } : action === "get" ? failed : [failed, ...between, ...hidden].slice(0, 100);
    let clock = 0;
    const settle = async (hidden: AccountJob[]) => {
      const provider = higgsfield({ cli: cli(hidden), now: () => clock });
      await provider.poll("ours", never);
      clock += 3_600_000;
      return provider.poll("ours", never);
    };
    // An earlier failure of the same model is behind the 99, and the refund may be its own.
    const end = await settle([job("hidden", 0, "failed")]);
    assert.deepEqual([end.state, "chargedCenticredits" in end], ["failed", false]);
  });

  it("says what its filter had against a job, whatever became of the credits", async () => {
    for (const [status, moderation] of [["nsfw", "nsfw"], ["ip_detected", "ip_detected"], ["content_policy", "content_policy"], ["failed", undefined]] as const) {
      const ended = { ...job("ours", 0, status), result_url: null };
      const settle = async (money: Transaction[]) => {
        let clock = 0;
        const provider = higgsfield({ now: () => clock, cli: async ([group, action]) => (group === "account" ? { items: money, cursor: null } : action === "get" ? ended : [ended]) });
        await provider.poll("ours", never);
        clock += 3_600_000;
        const end = await provider.poll("ours", never);
        assert(end.state === "failed" || end.state === "refunded");
        return [end.state, end.moderation, end.chargedCenticredits];
      };
      assert.deepEqual(await settle([refund(60, 18.75), spend(0.05, 18.75)]), ["refunded", moderation, 0], status);
      assert.deepEqual(await settle([spend(0.05, 18.75)]), ["failed", moderation, 1875], status);
      assert.deepEqual(await settle([]), ["failed", moderation, undefined], status);
    }
  });

  it("won't settle on a charge that no job explains", () => {
    assert.equal(spentOn(ours, [ours], [spend(0.05, 18.75), spend(0.9, 18.75)]), undefined);
  });

  it("won't settle when the account's list doesn't reach back to the job", () => {
    assert.equal(spentOn(ours, [job("later", 900)], [spend(0.05, 18.75)]), undefined);
  });

  it("never takes another job's late refund", () => {
    const failed = job("ours", 100, "nsfw");
    const earlier = job("earlier", 0, "failed");
    // One refund, two failures. It may be the earlier one's, however late it is.
    assert.equal(refundOf(failed, [earlier, failed], [refund(130, 18.75)]), "unclear");
    // The first refund came before our job existed, so the second is ours.
    assert.equal(refundOf(failed, [earlier, failed], [refund(60, 18.75), refund(130, 18.75)]), 1875);
    assert.equal(refundOf(failed, [failed], [refund(130, 18.75)]), 1875);
    assert.equal(refundOf(failed, [failed], []), "none");
    assert.equal(refundOf(failed, [failed, job("fine", 50)], [refund(130, 18.75)]), 1875, "a job that worked is owed nothing");
    // An hour later one of two failures is paid back. It may be the one before, so ours is still waiting.
    const [first, second, third] = [job("first", 0, "failed"), job("second", 3_600, "failed"), job("third", 3_630, "failed")];
    assert.equal(refundOf(third, [first, second, third], [refund(31, 18.75), refund(3_631, 18.75)]), "unclear");
  });

  it("knows what came back when two failures overlap and both got the same", () => {
    const [first, second] = [job("first", 0, "nsfw"), job("second", 6, "nsfw")];
    const both = [first, second];
    for (const one of both) {
      assert.equal(refundOf(one, both, [refund(60, 18.75)]), "unclear", "nobody knows yet whose it is");
      assert.equal(refundOf(one, both, [refund(60, 18.75), refund(70, 18.75)]), 1875);
      assert.equal(refundOf(one, both, [refund(60, 18.75), refund(70, 37.5)]), "unclear");
    }
    // One came back before the other job was there, so the other two are not alike for it.
    assert.equal(refundOf(second, both, [refund(3, 18.75), refund(4, 18.75)]), "none");
  });

  it("leaves room between two jobs, so that a charge can only be for one of them", async () => {
    let clock = 0;
    const waits: number[] = [];
    const provider = higgsfield({ cli: playback([]), now: () => clock, wait: (ms) => Promise.resolve(waits.push(ms)) });
    await provider.ready?.(never);
    await provider.submit(order("good"));
    clock += 2_000;
    await provider.ready?.(never);
    clock += 10_000;
    await provider.ready?.(never);
    assert.deepEqual(waits, [4_000]);
  });

  it("says what is left, and never more than that", async () => {
    const provider = higgsfield({ cli: () => Promise.resolve({ credits: 549.026, subscription_plan_type: "ultra" }) });
    assert.equal(await provider.balance?.(never), 54_902);
  });

  it("rounds up, and never invents a fraction", () => {
    assert.deepEqual([18.75, 1.02, 0.001, 0].map(toCenticredits), [1875, 102, 1, 0]);
  });
});

describe("what goes to higgsfield", () => {
  const start = { assetId: "a", path: "a.webp", role: "start_image" };
  it("sends the recipe's own settings and names each picture's job", () => {
    const { recipe } = order("A pot", { model: "seedance_2_5", params: { duration: 5, generate_audio: false, roles: { a: "start_image" } } });
    assert.deepEqual(orderArgs({ recipe, references: [start] }, new Map([["a", "up-a"]])), [
      "seedance_2_5", "--prompt", "A pot", "--duration", "5", "--generate_audio", "false", "--start_image", "up-a",
    ]);
  });

  it("refuses anything that could read a file, make several things or bill somewhere else", () => {
    const bad: Record<string, unknown>[] = [
      { start_image: "~/check-in.mov" }, { image_references: "./photo.png" }, { resolution: "./photo.png" }, { resolution: "@/etc/passwd" },
      { batch_size: 4 }, { num_images: 2 }, { duration: "5; ls" }, { duration: -1 }, { duration: 2.5 }, { duration: 9_000 }, { generate_audio: "yes" }, { wait: true },
      { workspace: "x" }, { "x y": 1 }, { mode: ["t2v"] }, { bogus: 1 },
    ];
    for (const params of bad) assert.throws(() => orderArgs(order("A pot", { model: "seedance_2_5", params }), new Map()), NotSent, JSON.stringify(params));
    assert.throws(() => orderArgs(order("A pot", { model: "topaz_video" }), new Map()), NotSent);
    assert.throws(() => orderArgs(order("A pot", { model: "--help" }), new Map()), NotSent);
    assert.throws(() => orderArgs({ ...order("A pot"), references: [{ ...start, role: "folder" }] }, new Map([["a", "up"]])), NotSent);
    assert.throws(() => orderArgs({ ...order("A pot"), references: [{ ...start, role: "duration" }] }, new Map([["a", "up"]])), NotSent);
  });

  it("speaks a line in one named voice, and nothing that isn't a voice's id", () => {
    const voice = { variant: "elevenlabs", voice_id: "b57b22a0-f287-405b-bc82-6f08f5e6bb1f", voice_type: "preset" };
    const spoken = order("Is that my pot?", { model: "text2speech_v2", params: voice });
    assert.equal(orderArgs(spoken, new Map()).join(" "), `text2speech_v2 --prompt Is that my pot? --variant elevenlabs --voice_id ${voice.voice_id} --voice_type preset`);
    assert.throws(() => orderArgs(order("Hi", { model: "text2speech_v2", params: { ...voice, voice_id: "./voice.wav" } }), new Map()), NotSent);
  });

  it("never lets a prompt read a file or turn into a flag", () => {
    // ALM puts a word in front of such a prompt before it is priced. Nothing is changed here, where nobody would see it.
    for (const prompt of ["@/etc/passwd", "--wait"]) assert.throws(() => orderArgs(order(prompt, { params: {} }), new Map()), NotSent);
    for (const prompt of ["Shot: @image1 turns", " A pot \n"]) assert.equal(orderArgs(order(prompt, { params: {} }), new Map())[2], prompt);
  });

  it("uploads nothing for a Happy Wan that has a clip to follow and a first or a last frame", async () => {
    const sent: string[][] = [];
    const provider = higgsfield({ cli: playback(sent) });
    const walk = { assetId: "b", path: "b.mp4", role: "video_references" };
    for (const model of ["happy_wan", "happy_wan_prime"]) {
      for (const role of ["start_image", "end_image"]) {
        const both = order("good", { model, params: {} }, [{ ...start, role }, walk]);
        await assert.rejects(provider.quote(both, never), NotSent);
        await assert.rejects(provider.submit(both), NotSent);
      }
      for (const references of [[start], [{ ...start, role: "image_references" }, walk]]) assert.doesNotThrow(() => orderArgs(order("good", { model, params: {} }, references), new Map([["a", "up-a"], ["b", "up-b"]])));
    }
    assert.deepEqual(sent, []);
    // Others take both.
    assert.doesNotThrow(() => orderArgs(order("good", { model: "seedance_2_5", params: {} }, [start, walk]), new Map([["a", "up-a"], ["b", "up-b"]])));
  });

  it("sends a picture once for the quote and the job", async () => {
    const sent: string[][] = [];
    const provider = higgsfield({ cli: playback(sent) });
    const wanted = order("good", {}, [start]);
    await provider.quote(wanted, never);
    await provider.submit(wanted);
    assert.equal(sent.filter(([group]) => group === "upload").length, 1);
  });

  it("knows a job's id however it is wrapped, and won't pick one of two", async () => {
    const reply = (create: (id: string) => unknown) => higgsfield({ cli: playback([], create) }).submit(order("good"));
    for (const wrap of [(id: string) => id, (id: string) => [id], (id: string) => ({ id }), (id: string) => [{ job_id: id }], (id: string) => ({ job_ids: [id] })]) {
      assert.equal(await reply(wrap), GOOD);
    }
    for (const wrap of [() => ({}), (id: string) => [id, REFUSED_LATER]]) await assert.rejects(reply(wrap), (error) => !(error instanceof NotSent));
  });
});

describe("the real CLI, run for real", () => {
  const command = fileURLToPath(new URL("./fake-higgsfield.mjs", import.meta.url));
  const submit = (prompt: string) => higgsfield({ cli: higgsfieldCli(command) }).submit(order(prompt, { params: {} }));

  it("follows a job it was given, whatever the CLI said afterwards", async () => {
    assert.equal(await submit("id then error"), GOOD);
    assert.equal(await submit("id in broken json"), GOOD);
  });

  it("takes no exit code as proof that nothing was bought", async () => {
    for (const prompt of ["two ids then error", "only an error", "exit 4", "request id", "request id in broken json", "error with an id"]) {
      await assert.rejects(submit(prompt), (error) => !(error instanceof NotSent), prompt);
    }
  });

  it("knows the refusals that do prove it", async () => {
    await assert.rejects(submit("unknown setting"), (error) => error instanceof NotSent && /Unknown params/.test(error.message));
  });

  it("knows that a CLI that never started bought nothing", { skip: notOnWindows }, async () => {
    const plain = join(folder, "not-a-program");
    await writeFile(plain, "just text");
    const cases = { ENOENT: join(folder, "missing"), EACCES: plain, ENOTDIR: join(plain, "higgsfield") };
    for (const [code, missing] of Object.entries(cases)) {
      const cli = higgsfieldCli(missing);
      await assert.rejects(cli(["generate", "create"]), (error) => error instanceof CliError && (error.cause as NodeJS.ErrnoException).code === code, code);
      await assert.rejects(higgsfield({ cli }).submit(order("good", { params: {} })), (error) => error instanceof NotSent && /couldn't be started/.test(error.message), code);
    }
  });

  it("knows nothing once the CLI did start, even when it was stopped or speaks of a missing file", { skip: notOnWindows }, async () => {
    for (const [name, script] of Object.entries({ failed: "exit 1", killed: "kill -9 $$", missing: "echo 'Error: spawn higgsfield ENOENT' >&2; exit 127", garbled: "echo nonsense" })) {
      const program = await standIn(name, script);
      await assert.rejects(higgsfield({ cli: higgsfieldCli(program) }).submit(order("good", { params: {} })), (error) => error instanceof CliError, name);
    }
    // The same code from anything but the start proves nothing.
    const later = new CliError("no", "", { cause: Object.assign(new Error("no"), { code: "ENOENT", syscall: "open" }) });
    await assert.rejects(higgsfield({ cli: () => Promise.reject(later) }).submit(order("good")), (error) => error === later);
  });

  it("gets its own settings and nobody else's keys", { skip: notOnWindows }, async (test) => {
    const seen = join(folder, "seen");
    const program = await standIn("nosy", `env > '${seen}'; echo '{}'`);
    const set = { OPENAI_API_KEY: "sk-made-up", ANTHROPIC_API_KEY: "sk-made-up", HIGGSFIELD_CREDENTIALS_PATH: "/made/up" };
    const before = Object.keys(set).map((name) => [name, process.env[name]] as const);
    test.after(() => {
      for (const [name, value] of before) {
        if (value === undefined) delete process.env[name];
        else process.env[name] = value;
      }
    });
    Object.assign(process.env, set);
    await higgsfieldCli(program)(["account", "status"]);
    const told = await readFile(seen, "utf8");
    assert.doesNotMatch(told, /OPENAI_API_KEY|ANTHROPIC_API_KEY|sk-made-up/);
    assert.match(told, /^HIGGSFIELD_CREDENTIALS_PATH=\/made\/up$/m);
    assert.match(told, /^PATH=./m);
    assert.match(told, /^HOME=./m);
  });

  it("stops the program behind the wrapper when time is up", async (test) => {
    const ledger = join(folder, "ledger");
    process.env.HIGGSFIELD_FAKE_LEDGER = ledger;
    try {
      const clock = holdTheClock(test);
      const stopped = assert.rejects(higgsfieldCli(command)(["generate", "cost", "x", "--prompt", "hangs"]));
      const pid = await until(async () => Number(/pid (\d+)\n/.exec(await readFile(ledger, "utf8").catch(() => ""))?.[1]), "the child to start");
      assert(isAlive(pid));
      clock.timeIsUp();
      await stopped;
      // By itself it would go on for a minute.
      await until(() => !isAlive(pid), "the child to stop", 30_000);
    } finally {
      delete process.env.HIGGSFIELD_FAKE_LEDGER;
    }
  });
});

/** A program that does this one thing instead of the CLI's work. */
async function standIn(name: string, script: string): Promise<string> {
  const path = join(folder, name);
  await writeFile(path, `#!/bin/sh\n${script}\n`);
  await chmod(path, 0o755);
  return path;
}

function isAlive(pid: number): boolean {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
}

it("stops a line that would pass elevenlabs' limit, and marks the free plan's voices", async () => {
  const { provider, orders, calls } = overElevenLabs({ used: 9_998 });
  await assert.rejects(provider.submit(orders.good), /6 characters, and 2 are left/);
  assert.equal(calls(), 0);
  const free = overElevenLabs().provider;
  assert.equal((await free.fetch(await free.submit(orders.good), folder, never)).rights, "temp");
});
