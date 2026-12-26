// @vitest-environment node
import { expect, it } from "vitest";
import { askEvent, spliceyContext } from "./splicey";

it("takes what a page sends with a turn, and an ask with its price", () => {
  const shoot = { name: "shoot", is: "button", label: "Shoot 4", box: [1652, 980, 100, 32], press: "Sends the four chosen shots to Higgsfield.", centicredits: 1875 };
  const map = { page: "/p/film/produce", title: "The shots of The Talk Show, with Gail", projectId: "film", size: [1768, 1030], things: [shoot] };
  const context = { ask: "splicey", step: "say", page: "p1", map, marks: [{ mark: 1, shape: "circle", on: [{ name: "shoot" }] }], pictures: [] };
  expect(spliceyContext.parse(context)).toEqual(context);
  expect(spliceyContext.safeParse({ ...context, map: { ...map, things: [{ ...shoot, box: [0, 0] }] } }).success).toBe(false);
  const event = { id: "e1", jobId: "j1", page: "p1", ask: { do: "press", name: "shoot", centicredits: 1875 } };
  expect(askEvent.parse(event)).toEqual(event);
  expect(askEvent.safeParse({ ...event, ask: { do: "approve", name: "shoot" } }).success).toBe(false);
});
