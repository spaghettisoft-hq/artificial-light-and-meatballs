import assert from "node:assert/strict";
import { spawn } from "node:child_process";
import { existsSync } from "node:fs";
import { createInterface } from "node:readline";
import { test } from "node:test";
import { fileURLToPath } from "node:url";

const script = fileURLToPath(new URL("dev-stack.mjs", import.meta.url));

async function startStack(t) {
  // What it says on its way out is the only clue when it doesn't start.
  const child = spawn(process.execPath, [script, "--json", "--web", "none"], {
    stdio: ["ignore", "pipe", "inherit"],
  });
  const gone = new Promise((resolve) => child.once("exit", resolve));
  const stop = () => (child.kill("SIGTERM"), gone);
  // Also when the other stack never starts. One left running would keep the tests from ending.
  t.after(stop);
  const line = await new Promise((resolve, reject) => {
    createInterface({ input: child.stdout }).once("line", resolve);
    child.once("exit", (code) => reject(new Error(`the stack exited with ${code}`)));
  });
  return { ...JSON.parse(line), stop };
}

const isRunning = (pid) => {
  try {
    return process.kill(pid, 0);
  } catch {
    return false;
  }
};

const titles = async (stack) => {
  const { entities } = await (await fetch(`${stack.api}/api/sync?scope=studio`)).json();
  return entities.map((entity) => entity.data.title).sort();
};

test("two stacks run at once and each cleans up only itself", async (t) => {
  const [first, second] = await Promise.all([startStack(t), startStack(t)]);
  assert.notEqual(first.api, second.api);
  assert.deepEqual(await titles(first), ["Nine O’Clock Noodles", "The Last Fork"]);

  assert.equal(await first.stop(), 0);
  for (const pid of Object.values(first.pids)) assert.equal(isRunning(pid), false);
  for (const folder of [first.dataDir, first.mediaDir]) assert.equal(existsSync(folder), false);
  assert.deepEqual(await titles(second), ["Nine O’Clock Noodles", "The Last Fork"]);

  assert.equal(await second.stop(), 0);
  for (const pid of Object.values(second.pids)) assert.equal(isRunning(pid), false);
});
