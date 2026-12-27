import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { demoClipFor, onboardingMediaManifest } from "./media";
// @ts-expect-error ESM script without declarations
import { factsOf, parseManifest, pinMedia, syncMedia } from "./media-sync.mjs";

async function withTempDir<T>(run: (dir: string) => Promise<T> | T): Promise<T> {
  const dir = mkdtempSync(join(tmpdir(), "alm-onboarding-media-"));
  try {
    return await run(dir);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}

describe("onboarding media sync", () => {
  it("pins clips with exact byte size and SHA-256, and syncs atomically from a folder", async () => {
    await withTempDir(async (dir) => {
      const sourceDir = join(dir, "src");
      const targetDir = join(dir, "out");
      const manifestPath = join(dir, "media.json");
      writeFileSync(manifestPath, `${JSON.stringify({ release: "onboarding-media-1", files: [] })}\n`);
      mkdirSync(sourceDir, { recursive: true });
      const video = Buffer.from("fake-mp4-bytes-for-test");
      const audio = Buffer.from("fake-wav-bytes-for-test");
      writeFileSync(join(sourceDir, "call.mp4"), video);
      writeFileSync(join(sourceDir, "launch-fx.wav"), audio);
      writeFileSync(join(sourceDir, "notes.txt"), "ignored");

      const pinned = pinMedia({ sourceDir, manifestPath });
      expect(pinned.release).toBe("onboarding-media-1");
      expect(pinned.files).toEqual([
        { name: "call.mp4", sceneKey: "call", mime: "video/mp4", ...factsOf(video) },
        { name: "launch-fx.wav", sceneKey: "launch", mime: "audio/wav", ...factsOf(audio) },
      ]);
      expect(demoClipFor("call", pinned)).toMatchObject({ name: "call.mp4", url: "/onboarding-media/call.mp4" });
      expect(demoClipFor("launch", pinned)).toBeNull();

      const first = await syncMedia({ manifestPath, targetDir, fromDir: sourceDir });
      expect(first).toEqual({ fetched: ["call.mp4", "launch-fx.wav"], skipped: [] });
      expect(readFileSync(join(targetDir, "call.mp4"))).toEqual(video);

      const second = await syncMedia({ manifestPath, targetDir, fromDir: sourceDir });
      expect(second).toEqual({ fetched: [], skipped: ["call.mp4", "launch-fx.wav"] });
    });
  });

  it("refuses a downloaded clip whose SHA-256 does not match media.json", async () => {
    await withTempDir(async (dir) => {
      const manifestPath = join(dir, "media.json");
      const targetDir = join(dir, "out");
      const expected = Buffer.from("good-clip");
      writeFileSync(
        manifestPath,
        JSON.stringify({
          release: "onboarding-media-1",
          files: [{ name: "knock.mp4", sceneKey: "knock", mime: "video/mp4", ...factsOf(expected) }],
        }),
      );

      await expect(syncMedia({ manifestPath, targetDir, download: async () => Buffer.from("tampered") })).rejects.toThrow(/does not match the size and SHA-256/);
    });
  });

  it("rejects unsafe filenames, duplicates, MIME mismatches, and unknown scene keys in both CLI and browser schemas", () => {
    const sha = "a".repeat(64);
    for (const bad of [
      { release: "onboarding-media-1", files: [{ name: "../evil.mp4", sceneKey: "call", mime: "video/mp4", bytes: 4, sha256: sha }] },
      { release: "onboarding-media-1", files: [{ name: "call.mp4", sceneKey: "other", mime: "video/mp4", bytes: 4, sha256: sha }] },
      { release: "onboarding-media-1", files: [{ name: "call.mp4", sceneKey: "call", mime: "audio/wav", bytes: 4, sha256: sha }] },
      {
        release: "onboarding-media-1",
        files: [
          { name: "call.mp4", sceneKey: "call", mime: "video/mp4", bytes: 4, sha256: sha },
          { name: "call.mp4", sceneKey: "call", mime: "video/mp4", bytes: 4, sha256: sha },
        ],
      },
    ]) {
      expect(() => parseManifest(bad)).toThrow();
      expect(() => onboardingMediaManifest.parse(bad)).toThrow();
    }
  });

  it("refuses to pin an empty clip and leaves media.json untouched", async () => {
    await withTempDir((dir) => {
      const sourceDir = join(dir, "src");
      const manifestPath = join(dir, "media.json");
      const initial = `${JSON.stringify({ release: "onboarding-media-1", files: [] }, null, 2)}\n`;
      writeFileSync(manifestPath, initial);
      mkdirSync(sourceDir, { recursive: true });
      writeFileSync(join(sourceDir, "call.mp4"), Buffer.alloc(0));

      expect(() => pinMedia({ sourceDir, manifestPath })).toThrow(/empty/);
      expect(readFileSync(manifestPath, "utf8")).toBe(initial);
    });
  });

  it("is a no-op when media.json has no pinned clips yet", async () => {
    await withTempDir(async (dir) => {
      const manifestPath = join(dir, "media.json");
      const targetDir = join(dir, "out");
      writeFileSync(manifestPath, JSON.stringify({ release: "onboarding-media-1", files: [] }));
      expect(await syncMedia({ manifestPath, targetDir })).toEqual({ fetched: [], skipped: [] });
    });
  });
});
