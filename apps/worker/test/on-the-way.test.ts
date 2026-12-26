// What a yes still waits for, from a list of entities. Whatever it asks ALM for is only written down.
import assert from "node:assert/strict";
import { it } from "node:test";
import type { DataOf, Entity } from "../../web/src/protocol/index.ts";
import type { JobContext } from "../src/job.ts";
import { Reading } from "../src/reading.ts";
import { onTheWay } from "../src/shoot/on-the-way.ts";
import { idFrom } from "../src/writes.ts";

type Job = DataOf<"job">;
type Hashes = Record<string, string>;

const YES = { approvalId: "yes", quoteId: "quote" };
const recipe = { provider: "higgsfield", model: "kling4_0", prompt: "Walk", params: { roles: { clip: "video_references" } }, referenceAssetIds: ["clip"], costCenticredits: 150 };
const entity = (kind: string, id: string, data: object): Entity => ({ id, kind, projectId: "film", rev: 1, updatedAt: "2026-12-01T00:00:00Z", deleted: false, data }) as unknown as Entity;
const again = idFrom("take", "again");

/** What is asked for when the first try ended like this. `priced` are the files of the price for a second one. */
async function asked(paid: Partial<Job["paid"]>, referenceHashes?: Hashes, priced?: { hashes?: Hashes }): Promise<string[]> {
  const paths: string[] = [];
  const ctx = { http: { json: async (_schema: unknown, path: string) => void paths.push(path) }, signal: new AbortController().signal } as unknown as JobContext;
  const now = new Reading([
    entity("shot", "shot", {}),
    entity("approval", "yes", { status: "approved", capCenticredits: 1000, spentCenticredits: 0, reservedCenticredits: 0 }),
    entity("job", "take", { type: "generate", status: "failed", input: { quoteId: "quote", shotId: "shot", recipe, ...(referenceHashes && { referenceHashes }) }, paid: { approvalId: "yes", quoteCenticredits: 150, ...paid } }),
    ...(priced ? [entity("job", again, { type: "quote", status: "succeeded", input: {}, result: { centicredits: [150], ...(priced.hashes && { referenceHashes: [priced.hashes] }) } })] : []),
  ]);
  const waits = await onTheWay(ctx, now, YES);
  assert.equal(waits !== undefined, paths.length > 0);
  return paths;
}

it("tries a plain failure once more, and never one whose files changed since the yes", async () => {
  for (const state of ["failed", "refunded"] as const) assert.deepEqual(await asked({ state }, { clip: "loud" }), ["/api/quotes"]);
  assert.deepEqual(await asked({ state: "failed", referenceChanged: true }, { clip: "loud" }), []);
  // Also when somebody asked for that price already.
  assert.deepEqual(await asked({ state: "failed", referenceChanged: true }, { clip: "loud" }, { hashes: { clip: "loud" } }), []);
  assert.deepEqual(await asked({ state: "unknown" }, { clip: "loud" }), []);
});

it("never sends again by itself what a filter turned down, whatever it is called and whoever asked for a price", async () => {
  for (const moderation of ["nsfw", "content_policy", "ip_detected", "safety_filter"] as const) {
    for (const state of ["failed", "refunded"] as const) {
      // There is room under the cap for five more, and the files are the ones he approved.
      assert.deepEqual(await asked({ state, moderation, chargedCenticredits: 0 }, { clip: "loud" }), [], `${state} ${moderation}`);
      assert.deepEqual(await asked({ state, moderation, chargedCenticredits: 0 }, { clip: "loud" }, { hashes: { clip: "loud" } }), []);
    }
    assert.deepEqual(await asked({ state: "unknown", moderation }, { clip: "loud" }), []);
  }
});

it("buys a second try only for the files he said yes to", async () => {
  const buys = ["/api/approvals/yes/jobs"];
  assert.deepEqual(await asked({ state: "refunded" }, { clip: "loud" }, { hashes: { clip: "loud" } }), buys);
  assert.deepEqual(await asked({ state: "refunded" }, { clip: "loud" }, { hashes: { clip: "silent" } }), []);
  // One from before ALM wrote them down was for the small copy, and a price of today is for the original.
  assert.deepEqual(await asked({ state: "refunded" }, undefined, { hashes: { clip: "loud" } }), []);
  assert.deepEqual(await asked({ state: "refunded" }, undefined, {}), buys);
});
