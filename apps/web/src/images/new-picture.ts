import { bookingFor } from "../production/booking";
import { type Take, takesOf, watchable } from "../production/read";
import { type Standing, standingOf } from "../production/standing";
import type { DataOf, EntityOf } from "../protocol";
import type { Store } from "../store";
import type { Size } from "./sizes";

type Shot = EntityOf<"shot">;

/** A clear, sharp still. He sees its price before anything is sent. */
const MODEL = "gpt_image_2_6";
/** The words go on afterwards, so they stay his to change. */
const ALWAYS = "One still picture with a clear subject and calm room for a headline. No words, letters, logos or frames in it";

const SHAPES: readonly DataOf<"project">["aspect"][] = ["1:1", "4:5", "9:16", "16:9"];

/** The nearest shape a project can have. The crop does the rest. */
export function aspectNear({ width, height }: Size): DataOf<"project">["aspect"] {
  const wanted = Math.log(width / height);
  const apart = (shape: string): number => {
    const [across = 1, down = 1] = shape.split(":").map(Number);
    return Math.abs(Math.log(across / down) - wanted);
  };
  return SHAPES.toSorted((a, b) => apart(a) - apart(b))[0] ?? "1:1";
}

/** Every picture he described, the newest first. */
const shotsOf = (store: Store, projectId: string): Shot[] => store.list("shot", projectId).toSorted((a, b) => b.id.localeCompare(a.id));

/**
 * Asks for the price of a new picture, on the same path as a shot in a film: a quote, his yes, then one paid
 * job. Nothing is spent here. The same words again are another try at the same shot, so `Booking` can see
 * when an earlier try is still unclear and refuse.
 */
export function askForPicture(store: Store, projectId: string, words: string, size: Size): void {
  const aspect = aspectNear(size);
  const same = shotsOf(store, projectId).find(({ data }) => data.prompt === words);
  const isRunning = same !== undefined && standingOf(store, same).type === "running";
  // It is on its way already, and he can see it.
  if (isRunning && store.get("project", projectId)?.data.aspect === aspect) return;
  let id = same && !isRunning ? same.id : "";
  store.change(id ? "Ask for another shape" : "Describe a new picture", (tx) => {
    // The price and the picture are for this shape, also when the words are old.
    tx.patch("project", projectId, { aspect });
    if (id) return;
    const [scene] = store.list("scene", projectId);
    const sceneId = scene?.id ?? tx.create("scene", { projectId, data: { order: "a0", title: "Pictures", status: "open", action: "", sound: "" } });
    id = tx.create("shot", { projectId, data: { sceneId, order: "a0", beatIds: [], title: "", camera: ALWAYS, prompt: words, characterIds: [], model: MODEL, params: {}, frames: 24 } });
  });
  void bookingFor(store, projectId).shoot([id]);
}

export type Making = { shot: Shot | undefined; standing: Standing; ready: readonly Take[] };

/** What became of the pictures he asked for. One that may have been charged comes before a newer one, because it waits for him. */
export function makingIn(store: Store, projectId: string): Making {
  const all = shotsOf(store, projectId).map((shot) => ({ shot, standing: standingOf(store, shot) }));
  const shown = all.find(({ standing }) => standing.type === "unknown") ?? all[0];
  const ready = all.flatMap(({ shot }) => watchable(takesOf(store, shot))).filter(({ data }) => store.get("asset", data.assetId)?.data.media === "image");
  return { shot: shown?.shot, standing: shown?.standing ?? { type: "idle" }, ready: ready.toSorted((a, b) => b.id.localeCompare(a.id)) };
}
