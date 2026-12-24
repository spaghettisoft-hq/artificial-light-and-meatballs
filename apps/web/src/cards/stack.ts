import { isGoing, type Work, workOf } from "../crew/jobs";
import { drawingNews } from "../production/stills";
import { drawingOf, isDrawing, waitsFor, wishIn } from "../production/drawing";
import { type Take, takesOf } from "../production/read";
import type { Store } from "../store";
import { isLocked, type Scene, scenesOf, shotsOf } from "../story/read";
import { noteOn } from "./keep";
import { hasSaid, type Wish, wish, YES } from "./note";

/** `moment` is a scene he has gone on from, while nobody knows yet what becomes of it. */
export type State = "waiting" | "moment" | "making" | "ready";
export type Card = { id: string; state: State; /** When it went to the back. Zero while it never did. */ turn: number; /** It came back unclear, so it is the next one. */ isBack: boolean; /** Somebody new he has to say yes to before it is drawn. */ waitsFor: string[] };

/** Every scene of a film, in its order. `later` says when he put one off. */
export function stackOf(store: Store, projectId: string, later: Readonly<Record<string, number>>): Card[] {
  return scenesOf(store, projectId).map((scene) => {
    const note = noteOn(scene.id);
    const { left, sent, isBack = false } = note;
    const isMaking = (sent !== undefined && sent !== YES) || drawingNews(store, scene)?.type === "drawing" ;
    const waitsFor = newIn(store, scene);
    // What he says about one that is being drawn, or that he said yes to, is for him to finish.
    const isOpen = !sent && hasSaid(note);
    const state = left && !sent ? "moment" : isLocked(scene) && !isOpen ? "ready" : (isMaking || waitsFor.length > 0) && !isOpen ? "making" : "waiting";
    return { id: scene.id, state, turn: Math.max(later[scene.id] ?? 0, madeAt(store, scene)), isBack, waitsFor };
  });
}

/** It is drawn once he has said yes to these. */
function newIn(store: Store, scene: Scene): string[] {
  const [shot] = shotsOf(store, scene);
  return shot && !drawingOf(store, scene) ? waitsFor(store, shot).map(({ id }) => id) : [];
}

/** "3 wait for two people", when scenes wait for somebody new. */
export function waitWords(stack: readonly Card[]): string | undefined {
  const all = stack.filter(({ waitsFor }) => waitsFor.length > 0);
  const people = new Set(all.flatMap(({ waitsFor }) => waitsFor)).size;
  return all.length === 0 ? undefined : `${all.length} ${all.length === 1 ? "waits" : "wait"} for ${countPeople(people)}`;
}
const NUMBERS = ["no", "one", "two", "three", "four", "five", "six", "seven", "eight", "nine", "ten"];
export const inWords = (n: number): string => NUMBERS[n] ?? String(n);
const countPeople = (n: number): string => (n === 1 ? "one person" : `${inWords(n)} people`);

/** Those that wait for him, the next one first. */
export function queueOf(stack: readonly Card[]): string[] {
  const place = ({ isBack, turn }: Card) => (isBack ? -1 : turn);
  return stack.filter(({ state }) => state === "waiting").sort((a, b) => place(a) - place(b)).map(({ id }) => id);
}

/** When this scene was made again. The first drawing takes its place in the film. */
function madeAt(store: Store, scene: Scene): number {
  const { all } = revisionsOf(store, scene);
  const last = all.at(-1);
  return all.length > 1 && last ? Date.parse(store.get("job", last.data.jobId)?.updatedAt ?? last.updatedAt) : 0;
}

/** The drawings of a scene, oldest first, and which of them is up. Footage and a picture of his own have none. */
export function revisionsOf(store: Store, scene: Scene): { all: Take[]; now: number } {
  const shown = drawingOf(store, scene);
  if (!shown) return { all: [], now: -1 };
  const all = takesOf(store, shown.shot).filter((take) => isDrawing(store, take) && ["ready", "picked"].includes(take.data.status));
  return { all, now: all.findIndex(({ id }) => id === shown.take.id) };
}

/** What he asked for when the picture that is up was made. */
export function askedFor(store: Store, scene: Scene): Wish | undefined {
  const { all, now } = revisionsOf(store, scene);
  const take = all[now];
  return take && wishIn(take);
}

/** What the last drawing was for, when nothing came of it. */
export function failedWish(store: Store, scene: Scene): Wish | undefined {
  const [shot] = shotsOf(store, scene);
  const last = shot && takesOf(store, shot).at(-1);
  return last?.data.status === "failed" ? wishIn(last) : undefined;
}

/** When an id was made. It is in its first twelve digits. */
export const madeWhen = (id: string): number => Number.parseInt(id.replaceAll("-", "").slice(0, 12), 16);

/** The drawing of a scene that he asked for and that has not ended. */
export function comingWork(store: Store, sceneId: string): Work | undefined {
  const scene = store.get("scene", sceneId);
  const [shot] = scene ? shotsOf(store, scene) : [];
  return shot && workOf(store, "draw", shot.projectId ?? "").findLast((each) => isGoing(each) && each.input.shotId === shot.id);
}

/** Since when it is on its way, and what he asked for. */
export function comingOf(store: Store, sceneId: string): { since: number; wish: Wish | undefined } | undefined {
  const work = comingWork(store, sceneId);
  if (!work) return undefined;
  const { recipe } = work.input as { recipe?: { params?: { note?: unknown } } };
  return { since: madeWhen(work.id), wish: wish.safeParse(recipe?.params?.note).data };
}
