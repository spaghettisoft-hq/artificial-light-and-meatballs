import * as z from "zod/mini";
import raw from "./media.json";

/** Scenes of "Are You Eating?" that may carry a prerelease demo clip alongside their still. */
export const DEMO_SCENE_KEYS = ["call", "launch", "knock"] as const;
export type DemoSceneKey = (typeof DEMO_SCENE_KEYS)[number];

const SAFE_NAME = /^[a-z0-9][a-z0-9._-]*\.(?:mp4|wav)$/;
const MIME_BY_EXT: Record<string, "video/mp4" | "audio/wav"> = { ".mp4": "video/mp4", ".wav": "audio/wav" };

const mediaFile = z
  .object({
    name: z.string().check(z.regex(SAFE_NAME)),
    sceneKey: z.enum(DEMO_SCENE_KEYS),
    mime: z.enum(["video/mp4", "audio/wav"]),
    bytes: z.int().check(z.gte(1)),
    sha256: z.string().check(z.regex(/^[0-9a-f]{64}$/)),
  })
  .check(z.refine(({ name, mime }) => MIME_BY_EXT[name.slice(name.lastIndexOf("."))] === mime, "MIME must match extension."));

export const onboardingMediaManifest = z.object({
  release: z.string().check(z.minLength(1)),
  files: z.array(mediaFile).check(z.refine((files) => new Set(files.map(({ name }) => name)).size === files.length, "Duplicate onboarding media filename.")),
});

export type OnboardingMediaFile = z.infer<typeof mediaFile>;
export type OnboardingMediaManifest = z.infer<typeof onboardingMediaManifest>;

export const ONBOARDING_MEDIA: OnboardingMediaManifest = onboardingMediaManifest.parse(raw);

/** Public path for a pinned demo clip, served only when fetched into `apps/web/public/onboarding-media/`. */
export function demoClipFor(sceneKey: DemoSceneKey, manifest: OnboardingMediaManifest = ONBOARDING_MEDIA): (OnboardingMediaFile & { url: string }) | null {
  const entry = manifest.files.find((file) => file.sceneKey === sceneKey && file.mime === "video/mp4");
  return entry ? { ...entry, url: `/onboarding-media/${entry.name}` } : null;
}
