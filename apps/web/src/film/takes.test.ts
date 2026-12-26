// @vitest-environment node
import { expect, it } from "vitest";
import { newestOf, shownOf } from "./takes";
import type { EntityOf } from "./types";

type Take = EntityOf<"take">;
const take = (number: number, status: Take["data"]["status"], more: { over?: string; file?: "image" | "video"; better?: string } = {}): Take =>
  ({ id: `t${number}`, kind: "take", data: { shotId: "s", number, status, ...(more.file && { assetId: more.file }), ...(more.better && { critic: { why: "", betterTakeId: more.better } }), recipe: { provider: "codex", model: "m", prompt: "", params: more.over ? { over: more.over } : {}, referenceAssetIds: [] } } }) as unknown as Take;
const mediaOf = ({ data }: Take) => data.assetId as "image" | "video" | undefined;

it("keeps up the drawing that a new one is drawn over, until it is there", () => {
  const [first, second] = [take(1, "ready", { file: "image" }), take(2, "ready", { file: "image" })];
  expect(newestOf([second, first])?.id).toBe("t2");
  // He went back to the first one and asked again. The second doesn't come back in between.
  for (const status of ["waiting", "failed"] as const) expect(newestOf([first, second, take(3, status, { over: "t1" })])?.id).toBe("t1");
  expect(newestOf([first, second, take(3, "ready", { over: "t1", file: "image" })])?.id).toBe("t3");
  expect(newestOf([first, second, take(3, "waiting")])?.id).toBe("t2");
  expect(newestOf([first, take(2, "rejected", { file: "image" }), take(3, "failed", { over: "t2" })])?.id).toBe("t1");
});

it("lets footage take the place of a drawing he only went back to, and never of his pick", () => {
  const clip = take(3, "ready", { file: "video" });
  expect(shownOf(take(1, "ready", { file: "image" }), clip, mediaOf)?.id).toBe("t3");
  expect(shownOf(take(1, "picked", { file: "image" }), clip, mediaOf)?.id).toBe("t1");
  expect(shownOf(take(1, "ready", { file: "image" }), take(2, "ready", { file: "image" }), mediaOf)?.id).toBe("t1");
  expect(shownOf(take(4, "ready", { file: "image" }), clip, mediaOf)?.id).toBe("t4");
});

it("shows the one of two takes that the critic liked, for as long as it is there", () => {
  const [drawing, better, passed] = [take(1, "ready", { file: "image" }), take(2, "ready", { file: "video" }), take(3, "ready", { file: "video", better: "t2" })];
  expect(newestOf([drawing, better, passed])?.id).toBe("t2");
  expect(newestOf([drawing, take(2, "rejected", { file: "video" }), passed])?.id).toBe("t3");
  // One that he asks for later is new, and nobody has compared it.
  expect(newestOf([drawing, better, passed, take(4, "ready", { file: "video" })])?.id).toBe("t4");
  expect(shownOf({ ...passed, data: { ...passed.data, status: "picked" } }, better, mediaOf)?.id).toBe("t3");
});
