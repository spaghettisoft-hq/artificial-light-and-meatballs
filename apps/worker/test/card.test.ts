// He talks through his scenes, and one open Claude answers. Against the real API, with a pretend one.
import assert from "node:assert/strict";
import { existsSync, readdirSync } from "node:fs";
import { it } from "node:test";
import { Stacks } from "../src/crew/stacks.ts";
import { newId } from "../../web/src/protocol/index.ts";
import { until } from "./fake-api.ts";
import { fakeAgents } from "./fake-agents.ts";
import { openStudio } from "./studio.ts";

const { at, projectId, ask } = await openStudio();
const agents = await fakeAgents(at("agents"));

const send = (step: string, prompt = "", about = newId(), project = projectId) => ask("crew", { prompt, context: { ask: "card", step, about } }, { project });
const say = async (prompt: string, about?: string) => (await send("say", prompt, about)).ended();
const pids = async () => new Set((await agents.requests()).map(({ pid }) => pid));
const isAlive = (pid: number): boolean => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

it("asks one open process for everything he says, and closes it when he leaves", async () => {
  await agents.play([{ tool: "claude", when: "said nothing yet", say: "none" }, { tool: "claude", when: "shorter", say: "words\nline 1: Shorter." }, { tool: "claude", say: "none" }]);
  assert.equal((await (await send("open")).ended()).status, "succeeded");
  const answers = [await say("shorter"), await say("I like it"), await say("shorter again")];
  assert.deepEqual(answers.map(({ status, result }) => [status, result?.reply]), [["succeeded", "words\nline 1: Shorter."], ["succeeded", "none"], ["succeeded", "words\nline 1: Shorter."]]);
  const all = await pids();
  assert.equal(all.size, 1);
  const [asked] = await agents.requests();
  assert.match(asked?.role ?? "", /They look at one scene at a time[\s\S]*Lewis: male, British/);
  await (await send("close")).ended();
  const [pid = 0] = all;
  await until(async () => !isAlive(pid), "the process to be gone");
  assert.deepEqual(existsSync(at("work/stacks")) ? readdirSync(at("work/stacks")) : [], []);
});

it("drops an answer when he goes on, and answers what he said in the end", async () => {
  await agents.play([{ tool: "claude", when: "forty-one", say: "words\nline 1: Forty-one." }, { tool: "claude", when: "Make it", say: "unclear", waitFor: "never" }, { tool: "claude", say: "none" }]);
  await (await send("open")).ended();
  const about = newId();
  const early = await send("say", "Make it", about);
  await until(async () => (await agents.requests()).length === 2, "the first words to be heard");
  const whole = await say("Make it forty-one", about);
  assert.equal(whole.result?.reply, "words\nline 1: Forty-one.");
  const first = await early.ended();
  assert.deepEqual([first.status, first.error], ["failed", "They went on."]);
  assert.equal((await pids()).size, 1, "Nobody had to start over.");
});

it("answers about the last scene too when he is on the next one already", async () => {
  await agents.play([{ tool: "claude", when: "scene two", say: "picture\npicture: A phone.", waitFor: "two" }, { tool: "claude", when: "scene three", say: "none" }]);
  const two = await send("say", "scene two");
  await until(async () => (await agents.requests()).length === 1, "it to be heard");
  const three = await send("say", "scene three");
  await agents.release("two");
  assert.deepEqual([(await two.ended()).result?.reply, (await three.ended()).result?.reply], ["picture\npicture: A phone.", "none"]);
});

it("starts another one when the last is gone, also in the middle of an answer", async () => {
  await agents.play([{ tool: "claude", when: "hangs", say: "none", waitFor: "never again" }, { tool: "claude", say: "none" }]);
  const lost = await send("say", "it hangs");
  await until(async () => (await agents.requests()).length === 1, "it to be heard");
  const [first] = await pids();
  process.kill(first ?? 0, "SIGKILL");
  const { status, error } = await lost.ended();
  assert.deepEqual([status, error], ["failed", "Claude stopped before it finished."]);
  assert.equal((await say("and again")).result?.reply, "none");
  assert.equal((await pids()).size, 2);
});

it("drops a question whose job is called off, asked or still waiting, and goes on with the next", async () => {
  await agents.play([{ tool: "claude", when: "scene two", say: "none", waitFor: "nobody" }, { tool: "claude", say: "none" }]);
  const stacks = new Stacks(at("called-off"));
  const [two, three] = [new AbortController(), new AbortController()];
  const asked = stacks.say("film", "two", "scene two", two.signal);
  await until(async () => (await agents.requests()).length === 1, "the second scene to be heard");
  const waiting = stacks.say("film", "three", "scene three", three.signal);
  const four = stacks.say("film", "four", "scene four");
  three.abort(new Error("off"));
  await assert.rejects(waiting, /off/);
  two.abort(new Error("off"));
  await assert.rejects(asked, /off/);
  assert.equal(await four, "none");
  assert.deepEqual((await agents.requests()).map(({ prompt }) => prompt), ["scene two", "scene four"]);
  assert.equal((await pids()).size, 1);
  await stacks.closeAll();
});

it("makes room for a new one only when nobody waits for the old one", async () => {
  await agents.play([{ tool: "claude", when: "scene two", say: "none", waitFor: "slow" }, { tool: "claude", say: "none" }]);
  const stacks = new Stacks(at("rotated"), 1);
  await stacks.open("film");
  const said = ["scene two", "scene three", "scene four"].map((prompt) => stacks.say("film", prompt, prompt));
  // The first one it was asked while it had room. It has none by now, and two more wait.
  await until(async () => (await agents.requests()).length === 2, "the second scene to be heard");
  const late = stacks.say("film", "scene five", "scene five");
  await agents.release("slow");
  assert.deepEqual(await Promise.all([...said, late]), ["none", "none", "none", "none"]);
  assert.equal((await pids()).size, 2);
  await stacks.say("film", "scene six", "scene six");
  assert.equal((await pids()).size, 3, "Nobody waited, so there is a new one.");
  await stacks.closeAll();
});

it("says why when it can't answer", async () => {
  await agents.play([{ tool: "claude", when: "limit", fail: "usage limit reached" }]);
  const { status, error } = await say("limit");
  assert.equal(status, "failed");
  assert.match(error ?? "", /^Claude has used up its subscription/);
});
