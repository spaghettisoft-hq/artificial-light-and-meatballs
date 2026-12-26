// @vitest-environment node
import { globSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { answering } from "./browser";
import { repo } from "./open-stack";

const root = join(repo, "apps/web");
const files = ["e2e/*.ts", "src/**/e2e/*.ts"].flatMap((pattern) => globSync(pattern, { cwd: root })).filter((file) => !file.endsWith("playwright.config.ts"));
const having = (words: RegExp, not?: RegExp) => files.filter((file) => {
  const text = readFileSync(join(root, file), "utf8");
  return words.test(text) && !not?.test(text);
});

it("has every browser test silent on the speakers of the Mac it runs on", () => {
  expect(files.length).toBeGreaterThan(15);
  // Import from src/test/browser.ts, which is Playwright with the sound off.
  expect(having(/from "(@playwright\/test|playwright|playwright-core)"/)).toEqual([]);
  // A browser that a test launches by itself needs `silence(context)`.
  expect(having(/\.launch(PersistentContext)?\(/, /\bsilence\b/)).toEqual([]);
});

describe("a browser that never opens a page", () => {
  type Given = Parameters<typeof answering>[0];
  const browser = (isStuck: boolean) => {
    const context = { newPage: () => (isStuck ? new Promise(() => undefined) : Promise.resolve({})), close: () => Promise.resolve() };
    // As much of a browser as is asked here.
    return { newContext: () => Promise.resolve(context), close: vi.fn(() => (isStuck ? new Promise<void>(() => undefined) : Promise.resolve())) } as unknown as Given;
  };

  it("makes way for a fresh one, and a working one is used as it is", async () => {
    const [stuck, fine] = [browser(true), browser(false)];
    const launch = vi.fn(async () => fine);
    expect(await answering(fine, launch, "webkit", 20)).toEqual({ browser: fine, spare: false });
    expect(launch).not.toHaveBeenCalled();
    expect(await answering(stuck, launch, "webkit", 20)).toEqual({ browser: fine, spare: true });
  });

  it("gets a third try, and then says that it is the browser", async () => {
    const all = [browser(true), browser(false)];
    expect((await answering(browser(true), async () => all.shift() as Given, "webkit", 20)).spare).toBe(true);
    expect(all).toEqual([]);
    const launch = vi.fn(async () => browser(true));
    await expect(answering(browser(true), launch, "webkit", 20)).rejects.toThrow("webkit started 3 times and never opened an empty page. This is the browser on this Mac and not ALM.");
    expect(launch).toHaveBeenCalledTimes(2);
  });
});
