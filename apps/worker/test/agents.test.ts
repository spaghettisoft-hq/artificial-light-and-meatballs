// The three command line tools, played by fakes that speak each one's own language.
import assert from "node:assert/strict";
import { mkdtemp, readdir, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { after, describe, it, mock } from "node:test";
import * as z from "zod/mini";
import { askFor, askWords } from "../src/agents/ask.ts";
import { parsePartial } from "../src/agents/partial.ts";
import { AgentError, type Model } from "../src/agents/types.ts";
import { readSubtitles } from "../src/panel/words.ts";
import { adapterFor, listProviders } from "../src/providers/registry.ts";
import { fakeAgents, type ToolName } from "./fake-agents.ts";
import { holdTheClock, until } from "./fake-api.ts";

const folder = await mkdtemp(join(tmpdir(), "alm-agents-"));
after(() => rm(folder, { recursive: true, force: true }));
const agents = await fakeAgents(folder);

const tools: [ToolName, Model, string][] = [
  ["claude", { vendor: "anthropic", model: "claude-test", effort: "low" }, "Claude"],
  ["codex", { vendor: "openai", model: "gpt-test", effort: "low" }, "Codex"],
  ["agy", { vendor: "google", model: "gemini-test", effort: "low" }, "Antigravity"],
];
const joke = z.object({ title: z.string(), lines: z.array(z.string()) });
const toast = { title: "Toast", lines: ["Who burned “this”?", "It was \\ on six."] };
const limits = { folder, signal: new AbortController().signal, minutes: 1 };
const failure = async (promise: Promise<unknown>): Promise<AgentError> => {
  const error: unknown = await promise.then(() => undefined, (one: unknown) => one);
  assert(error instanceof AgentError, String(error));
  return error;
};

for (const [tool, model, name] of tools) {
  describe(name, () => {
    const ask = { model, role: "You are funny.", prompt: "A toaster.", shape: joke };

    it("streams an answer, checks its shape and gets no API key", async () => {
      process.env.ANTHROPIC_API_KEY = "sk-never";
      process.env.OPENAI_API_KEY = "sk-never";
      await agents.play([{ say: toast }]);
      const parts: unknown[] = [];
      assert.deepEqual(await askFor({ ...ask, onPart: (part) => parts.push(part) }, limits), toast);
      assert(parts.length > 3, "It arrives in pieces.");
      assert(parts.some((part) => joke.safeParse(part).data?.lines[0]?.startsWith("Who bur")));
      const [request] = await agents.requests();
      assert.equal(request?.tool, tool);
      assert.match(request?.role ?? "", /You are funny\./);
      assert.deepEqual(request?.keys, []);
      assert.deepEqual((await readdir(folder)).filter((one) => one.startsWith("agent-")), [], "Its folder is gone.");
    });

    it("says plainly that a subscription is used up, and doesn't knock again", async () => {
      await agents.play([{ fail: "You've hit your usage limit." }]);
      const error = await failure(askFor(ask, limits));
      assert.equal(error.trouble, "limit");
      assert.equal(error.message, `${name} has used up its subscription for now.`);
      assert.equal((await agents.requests()).length, 1);
    });

    it("says who has to sign in", async () => {
      await agents.play([{ fail: "Error: not logged in." }]);
      assert.equal((await failure(askWords(ask, limits))).message, `${name} isn't signed in on the worker's Mac. Sign in there and try again.`);
    });

    it("tries an unusable answer once more and says what was wrong", async () => {
      await agents.play([{ say: { title: "No lines" }, once: true }, { when: "could not be used", say: toast }]);
      assert.deepEqual(await askFor(ask, limits), toast);
      assert.match((await agents.requests())[1]?.prompt ?? "", /lines/);
      await agents.play([{ say: { title: "Never any lines" } }]);
      assert.equal((await failure(askFor(ask, limits))).message, `${name} answered with something ALM can't use.`);
      assert.equal((await agents.requests()).length, 2);
    });

    it("stops the tool when time is up or the job is cancelled", async (test) => {
      await agents.play([{ hang: true }]);
      const started = (count: number) => until(async () => (await agents.requests()).length === count, "the tool to start");
      const clock = holdTheClock(test);
      const slow = failure(askWords(ask, limits));
      await started(1);
      clock.timeIsUp();
      assert.equal((await slow).trouble, "slow");
      const cancel = new AbortController();
      const cancelled = assert.rejects(askWords(ask, { ...limits, signal: cancel.signal }), /changed his mind/);
      await started(2);
      cancel.abort(new Error("He changed his mind."));
      await cancelled;
      const requests = await agents.requests();
      assert.equal(requests.length, 2);
      for (const { pid } of requests) assert.throws(() => process.kill(pid, 0), "Nothing is left running.");
    });
  });
}

it("stops Claude when it has a tool it shouldn't have", async () => {
  await agents.play([{ say: "Sure.", extraTool: "Bash" }]);
  const error = await failure(askWords({ model: tools[0]![1], role: "", prompt: "Hi" }, limits));
  assert.match(error.message, /tools it shouldn't have/);
  for (const { pid } of await agents.requests()) assert.throws(() => process.kill(pid, 0), "It is gone before the next try.");
});

it("reads the subtitles a render leaves behind", () => {
  const text = "1\n00:00:01,500 --> 00:00:02,000\nWhere is\nit?\n\n2\n00:01:00,000 --> 00:01:01,000\nGone.\n";
  assert.deepEqual(readSubtitles(text, 24), [{ start: 36, text: "Where is it?" }, { start: 1440, text: "Gone." }]);
});

it("reads JSON while it is still being written", () => {
  const whole = `Here: {"title": "A \\"b\\" \\u00e9", "lines": [{"text": "one, two", "n": 12}, {"text": "three"}], "why": "x"}`;
  let longest = 0;
  for (let at = 0; at <= whole.length; at++) {
    const part = parsePartial(whole.slice(0, at)) as { lines?: unknown[] } | undefined;
    if (at > 8) assert(part, whole.slice(0, at));
    assert((part?.lines?.length ?? 0) >= longest || at < 40);
    longest = Math.max(longest, part?.lines?.length ?? 0);
  }
  assert.deepEqual(parsePartial(whole), JSON.parse(whole.slice(6)));
  assert.deepEqual(parsePartial(`{"title": "Half a wo`), { title: "Half a wo" });
  assert.equal(parsePartial("Let me think."), undefined);
});

describe("a second try", () => {
  /** How often somebody is asked when every answer is as bad as this one. */
  async function calls(provider: string, answer: () => Promise<string>, mayRetry?: () => boolean): Promise<number> {
    const { models } = await adapterFor(provider);
    assert(models);
    const run = mock.method(models, "run", answer);
    try {
      const failed = await failure(askFor({ model: { provider, model: "m", effort: "low" }, role: "", prompt: "A toaster.", shape: joke }, { ...limits, ...(mayRetry && { mayRetry }) }));
      assert.equal(failed.trouble, "broken");
      return run.mock.callCount();
    } finally {
      run.mock.restore();
    }
  }
  const broken = () => Promise.reject(new AgentError("broken", "It stopped halfway."));
  const unusable = async () => JSON.stringify({ title: "Never any lines" });

  it("is never made where each one costs money, whatever went wrong", async () => {
    const metered = listProviders().filter(({ billing }) => billing.kind === "metered");
    assert(metered.length >= 5);
    for (const { id } of metered) {
      for (const answer of [broken, unusable]) {
        assert.equal(await calls(id, answer), 1, id);
        assert.equal(await calls(id, answer, () => true), 1, id);
      }
    }
  });

  it("is made once where it costs nothing", async () => {
    for (const id of ["claude", "codex", "ollama"]) for (const answer of [broken, unusable]) assert.equal(await calls(id, answer), 2, id);
    assert.equal(await calls("claude", broken, () => false), 1);
  });
});
