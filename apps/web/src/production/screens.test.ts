// @vitest-environment node
import { expect, it } from "vitest";
import type { EntityOf } from "../protocol";
import type { Reader } from "../store/reader";
import type { Shot } from "../story/read";
import { inCamera, onScreensIn } from "./screens";

const person = (name: string, more: object = {}) => ({ id: name.toLowerCase(), kind: "character", projectId: null, data: { name, description: "", notes: [], wardrobe: "", mannerisms: "", referenceAssetIds: [], likeness: "fictional", ...more } }) as unknown as EntityOf<"character">;

/** Whose face is on what, with `here` put in the shot and `away` only heard. */
function seen(action: string, here: string[] = ["teddy"], away: string[] = [], camera = ""): string[] {
  const all = [person("Teddy"), person("Lou"), person("Mary-Jane"), person("Mo", { likeness: "blocked" })];
  const store = { get: (kind: string) => (kind === "scene" ? { id: "s", data: { action } } : { id: "film", data: {} }), list: (kind: string) => (kind === "character" ? all : []) } as unknown as Reader;
  const shot = { id: "h", kind: "shot", projectId: "film", data: { sceneId: "s", characterIds: here, leftOutIds: away, prompt: "", camera } } as unknown as Shot;
  return onScreensIn(store, [shot], []).map(({ person: one, where }) => `${one.data.name} on ${where}`);
}

it("finds whose face plays on a screen", () => {
  expect(seen("Teddy watches Lou's face on his phone.", ["teddy"], ["lou"])).toEqual(["Lou on the phone's screen"]);
  // The cut may have put them among everybody we see.
  expect(seen("Teddy watches Lou’s face on his phone.", ["teddy", "lou"])).toEqual(["Lou on the phone's screen"]);
  // So may ALM's own camera, which is on whoever speaks.
  expect(seen("Teddy watches Lou's face on his phone.", ["teddy", "lou"], [], "Medium close-up on Lou")).toEqual(["Lou on the phone's screen"]);
  expect(seen("Lou's grinning face fills the TV.")).toEqual(["Lou on the TV's screen"]);
  expect(seen("Teddy holds up the phone showing Mary-Jane.")).toEqual(["Mary-Jane on the phone's screen"]);
  expect(seen("Close on Lou's face on Teddy's phone.")).toEqual(["Lou on the phone's screen"]);
  expect(seen("Teddy smiles at Lou on his phone.", ["teddy"], ["lou"])).toEqual(["Lou on the phone's screen"]);
  expect(seen("Lou laughs on the screen.", ["teddy"], ["lou"])).toEqual(["Lou on the screen"]);
});

it("leaves whoever only has a phone, or is only heard, as they are", () => {
  for (const [action, here, away] of [
    ["Teddy laughs at his phone. Lou waits.", ["teddy", "lou"], []],
    ["Teddy watches Lou type on his phone.", ["teddy", "lou"], []],
    ["Lou keeps their eyes on the phone.", ["lou"], []],
    ["Lou's eyes on his phone.", ["lou"], []],
    ["Lou's face glows in the light of the phone.", ["lou"], []],
    ["Teddy talks to Lou on the phone.", ["teddy"], ["lou"]],
    ["Lou laughs at Lou's face on the phone.", ["lou"], []],
    ["Teddy watches Mo's face on his phone.", ["teddy"], []],
    ["Teddy watches Lou on his phone. Later in the studio Lou's eyebrow rises.", ["teddy"], []],
    ["Lou's backpack lies by the phone.", ["teddy"], []],
    ["Lou's face on the poster.", ["teddy"], []],
  ] as const) expect(seen(action, [...here], [...away]), action).toEqual([]);
});

it("sees whom only the camera names, and not whose side it is on", () => {
  const all = [person("Grandma"), person("Lou"), person("Percy"), person("Host")];
  const store = { get: () => ({ id: "film", data: {} }), list: (kind: string) => (kind === "character" ? all : []) } as unknown as Reader;
  const by = (camera: string, leftOutIds: string[] = []) => inCamera(store, { id: "h", kind: "shot", projectId: "film", data: { sceneId: "s", characterIds: [], leftOutIds, prompt: "", camera } } as unknown as Shot).map(({ data }) => data.name);
  expect(by("Close on the phone in Grandma's hand, over her shoulder, holding still.")).toEqual(["Grandma"]);
  expect(by("Close on the phone in Grandma’s hand.", ["grandma"])).toEqual(["Grandma"]);
  expect(by("Medium over Percy's shoulder onto the phone.")).toEqual(["Percy"]);
  expect(by("From behind Lou, at eye level.")).toEqual(["Lou"]);
  expect(by("Close on the Host, with Percy's back to us.")).toEqual(["Percy", "Host"]);
  expect(by("Medium two-shot of Lou and Percy.")).toEqual(["Lou", "Percy"]);
  expect(by("Extreme close on Lou's eyes.")).toEqual(["Lou"]);
  for (const camera of ["Wide on the couch from Percy's side.", "Through Lou's eyes, holding still.", "Through the front camera of Lou's phone.", "Close on Grandma's empty chair.", "Wide on Grandma's back porch.", "At Percy's eye level, holding still.", "Close on the host desk.", "From behind the host desk.", "Medium on the desk, facing away from Lou.", ""]) expect(by(camera), camera).toEqual([]);
  // He took them out, and ALM's own camera was on them.
  expect(by("Medium close-up on Lou", ["lou"])).toEqual([]);
});
