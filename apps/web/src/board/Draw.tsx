import { useMemo } from "react";
import type { Wish } from "../cards/note";
import { startWork } from "../crew/jobs";
import { ApproveDialog, type Purpose } from "../production/ApproveDialog";
import { bookingFor, useBooking } from "../production/booking";
import { drawRest } from "../production/draw-rest";
import { castShots, suggestShots } from "../production/shots";
import { drawnFrom, type Engine, ownDrawingOf } from "../production/drawing";
import { canRedraw, drawable, drawingNews, drawingsFor, undrawn } from "../production/stills";
import { newId } from "../protocol";
import { useCommands } from "../shell/commands";
import { type Store, useSelect, useStore } from "../store";
import { type Scene, scenesOf, shotsOf } from "../story/read";
import { Button, type MenuItem } from "../ui";

/**
 * Draws each scene once. On the subscription it starts at once, because there is nothing to pay. A paid
 * one shows its price first. A scene without shots gets them, because a drawing is a take of one.
 */
function draw(store: Store, projectId: string, asked: readonly Scene[], engine: Engine = "free", change?: string, note?: Wish): boolean {
  // One may be on its way by the time he presses, and one is enough.
  const scenes = asked.filter((scene) => canRedraw(store, scene));
  if (scenes.length === 0 || bookingFor(store, projectId).get().busy) return false;
  const bare = scenes.filter((scene) => shotsOf(store, scene).length === 0);
  if (bare.length > 0) suggestShots(store, bare);
  const first = () => scenes.flatMap((scene) => shotsOf(store, scene)[0] ?? []);
  const askedShots = first();
  const askedIds = new Set(askedShots.map(({ id }) => id));
  if (engine === "paid") {
    void bookingFor(store, projectId).showPrice(askedShots.map(({ id }) => id), { stills: true });
    return true;
  }
  // What a still has to follow comes first, and one that can't be drawn yet says why.
  const { shots: ready, why } = drawable(store, projectId, askedShots);
  if (why) store.say(why);
  if (ready.length === 0) return false;
  const shots = () => ready.flatMap(({ id }) => store.get("shot", id) ?? []);
  // The studio checks everybody who is in the shot, so they have to be in it.
  castShots(store, shots());
  const noteFor = note && ((shot: { id: string }) => (askedIds.has(shot.id) ? note : undefined));
  const drawings = drawingsFor(store, projectId, shots(), shots().map(() => newId()), noteFor).map((drawing) => {
    const shown = change && scenes.map((scene) => ownDrawingOf(store, scene)).find((each) => each?.shot.id === drawing.shotId);
    return shown ? drawnFrom(store, shown.shot, shown.take, change, drawing) : drawing;
  });
  // One he went back to stands in the way of the new one.
  const held = shots().filter(({ data }) => data.pickedTakeId);
  if (held.length > 0) store.change("Draw it again", (tx) => held.forEach(({ id }) => tx.patch("shot", id, { pickedTakeId: null })));
  for (const drawing of drawings) startWork(store, "draw", projectId, drawing);
  return true;
}

/** For a scene's menu on the wall. */
export function drawItems(store: Store, scene: Scene): MenuItem[] {
  if (!canRedraw(store, scene)) return [];
  const label = undrawn(store, scene.projectId ?? "").includes(scene) ? "Draw it" : "Draw it again";
  const by = (engine: Engine) => () => void draw(store, scene.projectId ?? "", [scene], engine);
  return [{ id: "draw", label, onSelect: by("free") }, { id: "draw-paid", label: "Draw it with credits", onSelect: by("paid") }];
}

/**
 * Draws a scene again. With a `change`, it is the same picture with that one thing different, and `note` is all he
 * said and drew about it. False when it can't be drawn now.
 */
export const redraw = (store: Store, scene: Scene, change?: string, note?: Wish): boolean => draw(store, scene.projectId ?? "", [scene], "free", change, note);

/** Several at once, so that none of them is drawn after the old picture of another. */
export const redrawAll = (store: Store, projectId: string, scenes: readonly Scene[]): boolean => draw(store, projectId, scenes);

/** Shows what it costs to draw everything that is left. */
export const drawWithCredits = (store: Store, projectId: string): void => void draw(store, projectId, undrawn(store, projectId), "paid");

/** Offers a picture for every scene that has none. `wasStopped` is for a run he ended before they were all there. */
export function Draw({ projectId, wasStopped }: { projectId: string; wasStopped: boolean }) {
  const store = useStore();
  const { busy } = useBooking(useMemo(() => bookingFor(store, projectId), [store, projectId]));
  const missing = useSelect((each) => undrawn(each, projectId).length);
  const coming = useSelect((each) => scenesOf(each, projectId).filter((scene) => drawingNews(each, scene)?.type === "drawing").length);
  const drawAll = () => drawRest(store, projectId);
  useCommands(missing > 0 ? [{ id: "draw", title: "Draw the storyboard", group: "Scenes", words: "picture still sketch image generate", run: drawAll }] : []);
  if (missing + coming === 0) return null;
  return (
    <p className="run-line" role="status">
      {missing > 0 ? `${wasStopped ? "Stopped. " : ""}${scenes(missing)} ${missing === 1 ? "has" : "have"} no picture yet.` : `Drawing ${scenes(coming)}.`}
      {missing > 0 && (
        <Button look="quiet" disabled={busy} onClick={drawAll}>
          {wasStopped ? "Go on" : `Draw ${missing === 1 ? "it" : `all ${missing}`}`}
        </Button>
      )}
    </p>
  );
}

/** The question about credits, whoever on the wall asked for a price. */
export function DrawPrice({ projectId }: { projectId: string }) {
  const store = useStore();
  const booking = useMemo(() => bookingFor(store, projectId), [store, projectId]);
  const { stills, chosen } = useBooking(booking);
  return stills ? <ApproveDialog booking={booking} hasWatched={() => true} onPlay={() => undefined} purpose={purposeOf(chosen.size)} /> : null;
}

const purposeOf = (n: number): Purpose => ({ title: `Draw ${scenes(n)}`, reason: `Stills of ${scenes(n)}, for the storyboard`, basis: "Storyboard" });

const scenes = (n: number): string => (n === 1 ? "1 scene" : `${n} scenes`);
