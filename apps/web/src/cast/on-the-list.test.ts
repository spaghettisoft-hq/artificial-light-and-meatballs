// @vitest-environment node
import { expect, it } from "vitest";
import type { Reader } from "../store/reader";
import { onTheList } from "./on-the-list";

it("has nobody ALM found for one film before he says yes, and everybody he began himself", () => {
  const people = [["gail", undefined], ["yes", "approved"], ["his", "mockup"], ["found", "mockup"], ["waiter", "extra"]].map(([id, stage]) => ({ id, data: { ...(stage && { stage }) } }));
  const films = [{ data: {} }, { data: { casting: [{ role: "the host", characterId: "found" }, { role: "the guest", characterId: "yes" }] } }];
  const store = { list: (kind: string) => (kind === "character" ? people : films) } as unknown as Reader;
  expect(onTheList(store).map(({ id }) => id)).toEqual(["gail", "yes", "his"]);
});
