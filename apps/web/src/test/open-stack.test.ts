// @vitest-environment node
import { existsSync } from "node:fs";
import { mkdtemp, readFile, rm, writeFile } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it, onTestFinished } from "vitest";
import { openStack } from "./open-stack";

/** A stack in a folder of its own that says when it was started and when it was told to stop. */
async function stack(body: string) {
  const base = await mkdtemp(join(tmpdir(), "alm-open-stack-"));
  const folder = await mkdtemp(join(base, "own-"));
  const [script, log] = [join(base, "stack.mjs"), join(base, "log")];
  await writeFile(script, `
    import { appendFileSync } from "node:fs";
    const say = (word) => appendFileSync(${JSON.stringify(log)}, word + " ");
    process.on("SIGTERM", () => setTimeout(() => { say("stopped"); process.exit(0); }, 50));
    say("started");
    ${body}
  `);
  onTestFinished(() => rm(base, { recursive: true, force: true }));
  return { folder, script, said: () => readFile(log, "utf8") };
}

const FOREVER = "setInterval(() => {}, 1000);";

// Windows ends a process without asking it, so nothing there can say that it was told to stop.
const asks = it.skipIf(process.platform === "win32");

asks("stops a stack that takes too long to start, and removes its folder", async () => {
  const { folder, script, said } = await stack(FOREVER);
  await expect(openStack([], { folder, script, waitMs: 1500 })).rejects.toThrow("aborted");
  expect(await said()).toBe("started stopped ");
  expect(existsSync(folder)).toBe(false);
});

it("says at once that a stack died, and removes its folder", async () => {
  const { folder, script } = await stack("process.exit(1);");
  await expect(openStack([], { folder, script })).rejects.toThrow("stopped before it was up");
  expect(existsSync(folder)).toBe(false);
});

asks("stops a stack whose first words make no sense", async () => {
  const { script, said } = await stack(`console.log("hello"); ${FOREVER}`);
  await expect(openStack([], { script })).rejects.toThrow();
  expect(await said()).toBe("started stopped ");
});

asks("gives the addresses, and stops the stack when asked", async () => {
  const { folder, script, said } = await stack(`console.log(JSON.stringify({ url: "u", api: "a", sessionFile: "s", dataDir: "d" })); ${FOREVER}`);
  const { url, api, stop } = await openStack([], { folder, script });
  expect([url, api, existsSync(folder)]).toEqual(["u", "a", true]);
  await stop();
  expect(await said()).toBe("started stopped ");
  expect(existsSync(folder)).toBe(false);
});
