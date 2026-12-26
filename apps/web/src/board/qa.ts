import { isGoing, startWork, type Work, workOf } from "../crew/jobs";
import { stillComing, stillNumber, stillOf } from "../production/chain";
import { hasPicture, isDrawable, staleStill } from "../production/drawing";
import { drawStills, rechain } from "../production/rechain";
import { sceneMark } from "../production/scene-mark";
import { type InspectFinding, type InspectFix, inspectResult, type InspectResult, MOST_CHECKED } from "../protocol";
import { PROVIDERS } from "../protocol/providers";
import type { Store } from "../store";
import { markOf } from "../story/keyframes";
import { cardWords, isLocked, type Scene, scenesOf, type Shot, shotsOf } from "../story/read";
import { redraw } from "./Draw";
import { filmIn3d, filmingOf } from "./previs";

/** Whether there is a picture to check. Words on a black card, and a scene nobody has drawn, have none. */
export const canCheck = (store: Store, scene: Scene): boolean =>
  isDrawable(store, scene.projectId) && cardWords(store, scene) === undefined && (scene.data.previs !== undefined || hasPicture(store, scene));

export const toCheck = (store: Store, projectId: string): Scene[] => scenesOf(store, projectId).filter((scene) => canCheck(store, scene));

/** Has the worker look at these scenes, for nothing. With a `provider` a model on this computer looks as well. */
export function check(store: Store, projectId: string, scenes: readonly Scene[], provider?: string): void {
  const sceneIds = scenes.slice(0, MOST_CHECKED).map(({ id }) => id);
  if (sceneIds.length > 0) startWork(store, "inspect", projectId, { sceneIds, ...(provider && { provider }) });
}

/** A model on this computer that can look at pictures, when its program runs. */
export function eyesHere(store: Store): { id: string; label: string } | undefined {
  const ready = store.settings.models.filter(({ state }) => state === "ready").map(({ vendor }) => PROVIDERS.get(vendor));
  return ready.find((one) => one?.isLocal && one.capabilities.includes("images"));
}

/** A still that was drawn before something it follows changed. */
export type Behind = { shot: Shot; number: number; why: "staging" | "master" | "hero" };

/** The stills of a scene that are behind, as the film is right now. One that is being drawn again is on its way out of here. */
export const stillsBehind = (store: Store, scene: Scene): Behind[] =>
  shotsOf(store, scene).flatMap((shot) => {
    const still = stillOf(store, shot);
    const why = still && !isDrawing(store, shot) ? staleStill(store, shot, still) : undefined;
    return why === undefined || why === "loose" ? [] : [{ shot, number: stillNumber(store, shot), why }];
  });

const isDrawing = (store: Store, shot: Shot): boolean =>
  stillComing(store, shot) !== undefined || workOf(store, "draw", shot.projectId).some((work) => isGoing(work) && work.input.shotId === shot.id);

/** Whether the shot in 3D has to be filmed again before a still can be drawn from it. */
const isUnfilmed = ({ data: { previs } }: Scene): boolean => previs !== undefined && previs.mark !== markOf(previs.spec);

/** "Still 2 is from before Still 1 changed." */
function behindWords(all: readonly Behind[]): string {
  const [first] = all;
  if (!first) return "";
  const who = all.length === 1 ? `Still ${first.number} is` : `${all.length} stills are`;
  const what = all.every(({ why }) => why === "staging") ? "the shot in 3D changed" : all.every(({ why }) => why === "master") ? "Still 1 changed" : all.length === 1 ? "the still it follows changed" : "what they follow changed";
  return `${who} from before ${what}.`;
}

/** What there is to say and to press about the stills of a scene that are behind, or nothing when none is. */
export function behindIn(store: Store, scene: Scene): { words: string; label: string; count: number; isBusy: boolean } | undefined {
  const all = stillsBehind(store, scene);
  const [first] = all;
  if (!first) return undefined;
  const isFirst3d = wantsFilm(scene, all);
  const isBusy = isFirst3d && isGoing(filmingOf(store, scene));
  const label = isBusy ? "Rendering 3D" : isFirst3d ? "Re-render 3D" : all.length === 1 ? `Re-chain Still ${first.number}` : `Re-chain ${all.length} stills`;
  return { words: behindWords(all), label, count: all.length, isBusy };
}

/** A still drawn now would come from the old shot in 3D. */
const wantsFilm = (scene: Scene, all: readonly Behind[]): boolean => isUnfilmed(scene) && all.some(({ why }) => why === "staging");

/** Has them drawn again, after what they follow is there. */
export function fixBehind(store: Store, scene: Scene): void {
  const all = stillsBehind(store, scene);
  if (wantsFilm(scene, all)) return rerender(store, scene);
  orSay(store, () => rechain(store, all.map(({ shot }) => shot.id)), "Those stills can’t be drawn right now.");
}

/** Does it, and never leaves him without a word when nothing came of it. What it said itself is the better one. */
function orSay(store: Store, work: () => boolean, words: string): void {
  const before = store.notice;
  if (!work() && store.notice === before) store.say(words);
}

/** Films the shot in 3D once more, with a frame for each line, and leaves alone how the film shows the scene. */
const rerender = (store: Store, scene: Scene): void => filmIn3d(store, scene, store.get("scene", scene.id)?.data.previs?.mode);

/** Does what a finding offers. Nothing about an approved scene changes, and every still that comes of it is a new take. */
export function fix(store: Store, { kind, sceneId, shotId }: InspectFix): void {
  const scene = store.get("scene", store.get("shot", shotId)?.data.sceneId ?? sceneId);
  if (!scene) return store.say("That scene isn’t in the film any more.");
  if (isLocked(scene)) return store.say("This scene is approved. Set it to Revise to change anything about it.");
  switch (kind) {
    case "rechain":
      return orSay(store, () => (shotId === undefined ? drawStills(store, scene) : rechain(store, [shotId])), "That still can’t be drawn right now.");
    case "redraw":
      return orSay(store, () => redraw(store, scene), "That scene can’t be drawn right now.");
    case "addKeyframe":
    case "rerenderPrevis":
      return rerender(store, scene);
    default: {
      const _exhaustive: never = kind;
      return _exhaustive;
    }
  }
}

/** Whether what a finding offers is under way already. */
export function isFixing(store: Store, { kind, sceneId, shotId }: InspectFix): boolean {
  const scene = store.get("scene", sceneId);
  if (kind === "addKeyframe" || kind === "rerenderPrevis") return scene !== undefined && isGoing(filmingOf(store, scene));
  const shots = shotId === undefined ? (scene ? shotsOf(store, scene) : []) : [store.get("shot", shotId)];
  return shots.some((shot) => shot && isDrawing(store, shot));
}

const read = new WeakMap<object, InspectResult | null>();
function resultOf({ result }: Work): InspectResult | undefined {
  if (!result) return undefined;
  const known = read.get(result) ?? inspectResult.safeParse(result).data ?? null;
  read.set(result, known);
  return known ?? undefined;
}

const isAbout = ({ input }: Work, sceneId: string): boolean => Array.isArray(input.sceneIds) && input.sceneIds.includes(sceneId);

export type Checked =
  | { type: "never" }
  | { type: "checking"; fraction: number }
  | { type: "failed"; words: string }
  /** The scene is another one by now, so what was said about it may not hold. */
  | { type: "old" }
  | { type: "done"; findings: readonly InspectFinding[]; lookedBy?: string };

/** Every check of a film, the last one last. */
export const checksOf = (store: Store, projectId: string | null): Work[] => workOf(store, "inspect", projectId);

/** What came of the last check of a scene. */
export function checkedOf(store: Store, scene: Scene, checks = checksOf(store, scene.projectId)): Checked {
  const last = checks.findLast((work) => isAbout(work, scene.id) && work.status !== "cancelled");
  if (!last) return { type: "never" };
  if (isGoing(last)) return { type: "checking", fraction: last.progress?.fraction ?? 0 };
  if (last.status === "failed") return { type: "failed", words: last.error ?? "It couldn’t be checked." };
  const result = resultOf(last);
  if (!result || result.marks?.[scene.id] !== sceneMark(store, scene)) return { type: "old" };
  // What is said of no scene, such as that nobody could look, counts for each.
  const findings = result.findings.filter(({ sceneId }) => sceneId === undefined || sceneId === scene.id);
  return { type: "done", findings, ...(result.lookedBy !== undefined && { lookedBy: result.lookedBy }) };
}

/** What the last check of a scene found, besides the stills that the page knows are behind. */
export function findingsOf(store: Store, scene: Scene, checked = checkedOf(store, scene)): InspectFinding[] {
  if (checked.type !== "done") return [];
  const behind = stillsBehind(store, scene);
  // The page knows these by itself, the moment they are true. What was found about another still of the scene stays.
  const isKnown = ({ code, fix: way }: InspectFinding): boolean =>
    (code === "staleStill" && way?.shotId !== undefined && behind.some(({ shot }) => shot.id === way.shotId)) || (code === "oldPrevis" && behind.some(({ why }) => why === "staging"));
  return checked.findings.filter((one) => !isKnown(one));
}
