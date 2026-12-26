// @vitest-environment node
import { expect, it } from "vitest";
import type { DataOf, EntityOf } from "../protocol";
import { isInFilm, peopleOf } from "./casting";

const entity = <T,>(id: string, projectId: string | null, data: object) => ({ id, projectId, data }) as unknown as T;
const film = entity<EntityOf<"project">>("film", null, { casting: [{ role: "Moderator", characterId: "hers" }] });
const who = (id: string, more: Partial<DataOf<"character">> = {}, projectId: string | null = null) => entity<EntityOf<"character">>(id, projectId, { name: "Moderator", likeness: "fictional", ...more });

it("keeps somebody found for a film in that one, until he says yes", () => {
  expect(isInFilm(who("hers", { stage: "mockup" }), film)).toBe(true);
  expect(isInFilm(who("another", { stage: "mockup" }), film)).toBe(false);
  expect(isInFilm(who("another", { stage: "extra" }), film)).toBe(false);
  expect(isInFilm(who("another", { stage: "approved" }), film)).toBe(true);
  expect(isInFilm(who("known"), film)).toBe(true);
});

it("never forgets whom he blocked, and leaves other films' own people there", () => {
  expect(isInFilm(who("no", { stage: "mockup", likeness: "blocked" }), film)).toBe(true);
  expect(isInFilm(who("own", {}, "film"), film)).toBe(true);
  expect(isInFilm(who("theirs", {}, "another film"), film)).toBe(false);
});

it("has the one it cast when another is called the same", () => {
  const [hers, another, gail] = [who("hers", { stage: "mockup" }), who("another", { stage: "approved" }), who("gail", { name: "Gail" })];
  expect(peopleOf([another, hers, gail], film)).toEqual([hers, gail]);
  expect(peopleOf([another, gail], entity("next", null, {}))).toEqual([another, gail]);
});
