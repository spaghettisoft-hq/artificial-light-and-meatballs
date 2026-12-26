// Which answers of a provider are its filter's no. Whatever isn't one ends like any other failure.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { Moderation } from "../../web/src/protocol/kinds.ts";
import { moderationFrom, moderationIn, moderationOf } from "../src/providers/moderation.ts";

const said: [unknown, Moderation | undefined][] = [
  // A code where others have a sentence.
  [{ error: "ip_detected" }, "ip_detected"],
  [{ error: "content_policy_violation" }, "content_policy"],
  [{ error: "content_policy" }, "content_policy"],
  [{ error: "nsfw" }, "nsfw"],
  [{ failMsg: "safety_filter" }, "safety_filter"],
  [{ failMsg: "content_moderation", failCode: "500" }, "content_policy"],
  [{ error: { message: "Stopped: content_policy_violation (422)." } }, "content_policy"],
  [{ error: "Rejected by safety_filter for this prompt" }, "safety_filter"],
  [{ error: "Blocked, ip_detected." }, "ip_detected"],
  // What was sent comes back, and says nothing about the answer.
  [{ error: "Timed out", params: { prompt: "an nsfw lamp", style: "nsfw" } }, undefined],
  [{ detail: [{ msg: "Too long", type: "value_error", input: "content_policy", ctx: { reason: "nsfw" } }], param: "nsfw", prompt: "nsfw" }, undefined],
  // And these are no filter.
  [{ error: "runner_server_error" }, undefined],
  [{ error: "Rate policy: ask again in a minute" }, undefined],
  [{ code: 402, msg: "Not enough credits" }, undefined],
  ["", undefined],
  [null, undefined],
];
for (const [answer, moderation] of said) it(`${JSON.stringify(answer)} is ${moderation ?? "no filter"}`, () => assert.equal(moderationFrom(answer), moderation));

it("knows a status by itself, and a sentence", () => {
  assert.deepEqual(["nsfw", "ip_detected", "moderated", "failed"].map(moderationOf), ["nsfw", "ip_detected", "safety_filter", undefined]);
  assert.equal(moderationIn("This contains copyrighted characters."), "ip_detected");
});
