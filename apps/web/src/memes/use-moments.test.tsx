import { renderHook, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import type { EntityOf } from "../protocol";
import { useMoments } from "./use-moments";

afterEach(() => vi.unstubAllGlobals());

const clip = (strip: string, seconds: number): EntityOf<"asset"> => ({
  id: strip, kind: "asset", projectId: null, rev: 1, deleted: false, updatedAt: "", updatedBy: { type: "owner", name: "Director" },
  data: {
    sha256: strip, name: strip, mime: "video/mp4", bytes: 1, media: "video", frames: seconds * 24, fps: 24, rights: "cleared", origin: "upload",
    silentOnly: true, workspace: "studio", tags: [], derived: { strip },
  },
});

it("never hands out the moments of the clip before", async () => {
  // Nothing can be drawn here, so each clip gets the one moment that a quiet clip gets.
  vi.stubGlobal("fetch", async () => Promise.reject(new Error("no pictures here")));
  const seen: [string, number | undefined][] = [];
  const { rerender } = renderHook(
    ({ asset }) => {
      const moments = useMoments(asset, 24);
      seen.push([asset.id, moments?.[0]?.frames]);
    },
    { initialProps: { asset: clip("long", 30) } },
  );
  await waitFor(() => expect(seen.at(-1)).toEqual(["long", 120]));
  rerender({ asset: clip("short", 3) });
  await waitFor(() => expect(seen.at(-1)).toEqual(["short", 72]));
  expect(seen.filter(([id]) => id === "short").map(([, frames]) => frames)).not.toContain(120);
});
