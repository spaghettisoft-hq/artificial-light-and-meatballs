// @vitest-environment node
import { expect, it } from "vitest";
import type { HistoryEntry } from "../../protocol/wire";
import { Api } from "../../store";

it("finds what a cut said however many edits ago, while new ones come in", async () => {
  let count = 1203;
  const entry = (rev: number): HistoryEntry => ({ seq: rev * 10, changeId: `c${rev}`, label: "Edit", author: { type: "owner", name: "Director" }, at: "", before: {}, after: { rev } });
  const asked: string[] = [];
  const api = new Api(async (path) => {
    asked.push(path);
    const until = Number(new URL(path, "http://studio.test").searchParams.get("until") ?? Number.POSITIVE_INFINITY);
    const page = Array.from({ length: count }, (_, index) => entry(count - index)).filter(({ seq }) => seq <= until).slice(0, 500);
    count += 1;
    return new Response(JSON.stringify(page), { headers: { "Content-Type": "application/json" } });
  });
  for (const rev of [1, 700, 1203]) expect((await api.revision("cut", rev))?.after).toEqual({ rev });
  expect(await api.revision("cut", 5000)).toBeUndefined();
  expect(asked[0]).toBe("/api/entities/cut/history");
});
