import { type DataOf, newId } from "../protocol";
import { type Onboarding, ONBOARDING_STEPS, type OnboardingStep } from "../protocol/settings";
import type { Reader } from "../store/reader";

/** What a first film says and how long it takes, before anybody changed it. */
export const STARTER = {
  title: "Are You Eating?",
  sceneTitle: "The call",
  action: "Nonna peers over her glasses at a tablet propped against a tomato can, a steaming red pot on the stove behind her.",
  line: "Are you eating?",
  frames: 72,
} as const;

/** The film itself. Whatever was written down about the steps gives way to it. */
export type Facts = {
  hasPicture: boolean;
  /** Something in the film is not as ALM made it. */
  isChanged: boolean;
  scenes: number;
  /** A take that was shot, and not a drawing. */
  hasTake: boolean;
};

/** With this many the writers have done their part, whoever wrote them. */
const GROWN = 3;

export const begin = (projectId: string = newId()): Onboarding => ({ version: 1, status: "open", at: "picture", projectId, passed: [] });

const indexOf = (step: OnboardingStep): number => ONBOARDING_STEPS.indexOf(step);

/** The last step that the film is ready for. */
function furthest({ hasPicture, isChanged, scenes }: Facts, passed: Onboarding["passed"]): OnboardingStep {
  if (!hasPicture) return "picture";
  if (!isChanged) return "change";
  return scenes >= GROWN || passed.includes("writer") ? "shoot" : "writer";
}

/**
 * Where they are, by what is there. It only ever goes back, to the first step whose work is missing, and it only
 * says so: it changes nothing and starts nothing.
 */
export function reconcile(saved: Onboarding, facts: Facts): Onboarding {
  const last = furthest(facts, saved.passed);
  return indexOf(saved.at) <= indexOf(last) ? saved : { ...saved, at: last };
}

const pass = (passed: Onboarding["passed"], step: "writer" | "shoot"): Onboarding["passed"] => (passed.includes(step) ? passed : [...passed, step]);

/** One step on. It is the same one when this step's work isn't there yet, except where the step can be passed over. */
export function next(saved: Onboarding, facts: Facts): Onboarding {
  const now = reconcile(saved, facts);
  switch (now.at) {
    case "picture":
      return facts.hasPicture ? { ...now, at: "change" } : now;
    case "change":
      return facts.isChanged ? { ...now, at: "writer" } : now;
    case "writer":
      return { ...now, at: "iterate", passed: facts.scenes >= GROWN ? now.passed : pass(now.passed, "writer") };
    case "iterate":
      return { ...now, at: "shoot" };
    case "shoot":
      return finish(now, facts);
  }
}

/** Setup is over, and the film stays as it is. */
export const finish = (saved: Onboarding, facts: Facts): Onboarding => ({ ...saved, status: "done", passed: facts.hasTake ? saved.passed : pass(saved.passed, "shoot") });

/** Previous v1 starter line, kept recognized so an untouched existing first film doesn't look edited after upgrade. */
const LEGACY_STARTER_LINE = "Nobody touched the last meatball.";

const isAsStarted = ({ line, move, advance }: DataOf<"beat">): boolean =>
  (line === STARTER.line || line === LEGACY_STARTER_LINE) && move === undefined && advance.type === "frames" && advance.frames === STARTER.frames;

const NO_FILM: Facts = { hasPicture: false, isChanged: false, scenes: 0, hasTake: false };

export function factsOf(store: Reader, projectId: string): Facts {
  // Its scenes are still on the device when the film itself was deleted.
  if (!store.get("project", projectId)) return NO_FILM;
  const scenes = store.list("scene", projectId);
  const beats = store.list("beat", projectId);
  const takes = store.list("take", projectId);
  const has = (id: string | undefined): boolean => store.get("asset", id) !== undefined;
  return {
    hasPicture: [...scenes.map(({ data }) => data.frameAssetId), ...beats.map(({ data }) => data.frameAssetId), ...takes.map(({ data }) => data.assetId)].some(has),
    isChanged: scenes.length > 0 && !(scenes.length === 1 && beats.length === 1 && beats.every(({ data }) => isAsStarted(data))),
    scenes: scenes.length,
    hasTake: takes.some(({ data }) => store.get("asset", data.assetId)?.data.media === "video"),
  };
}
