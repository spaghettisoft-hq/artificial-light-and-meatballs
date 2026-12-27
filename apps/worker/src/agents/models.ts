import { providerIn } from "../providers/legacy.ts";
import { heldTo } from "../providers/local.ts";
import { adapterFor, checkStays, getProvider, hasCapability, isLocalProvider, toolName } from "../providers/registry.ts";
import type { Capability, ProviderEntry } from "../providers/types.ts";
import { AgentError, type Model } from "./types.ts";

type Played = Model & { provider: string };

/** A model by what its provider's entry in `providers/registry.json` calls it. A part can't go to somebody who can't do what it needs. */
export function play(provider: string, kind: keyof NonNullable<ProviderEntry["models"]>, effort: Model["effort"], ...needs: Capability[]): Played {
  const model = getProvider(provider)?.models?.[kind];
  if (!model) throw new Error(`${provider} has no ${kind} model in the registry.`);
  const missing = needs.filter((need) => !hasCapability(provider, need));
  if (missing.length > 0) throw new Error(`${provider} was given a part that needs ${missing.join(" and ")}.`);
  return { provider, model, effort };
}

/** Who plays which part. One line each. The models themselves are in the registry. */
export const MODELS = {
  writerClaude: play("claude", "writer", "medium"),
  writerCodex: play("codex", "writer", "medium"),
  writerGemini: play("google", "writer", "low"),
  script: play("claude", "writer", "low"),
  alternates: play("claude", "fast", "low"),
  memeSituation: play("claude", "writer", "low", "images"),
  memeDialogue: play("codex", "writer", "low", "images"),
  memeWrong: play("claude", "writer", "low", "images"),
  /** It only hands the words to the drawing tool. */
  drawing: play("codex", "draw", "low", "draw"),
  drawingGemini: play("google", "draw", "low", "draw"),
  /** Says what a photo of somebody shows. The director lets photos go to ChatGPT, and to nobody else who writes. */
  photo: play("codex", "fast", "low", "images"),
  /** Who somebody is, from their picture. It is read in every film they are in. */
  character: play("claude", "writer", "medium", "images"),
  /** Holds two pictures side by side and says whether it is the same person. */
  sameness: play("claude", "writer", "low", "images"),
  /** Fills in what a workspace's book doesn't say. Every writer believes it afterwards. */
  book: play("claude", "writer", "medium", "images"),
  crew: play("claude", "fast", "medium", "tools"),
  /** One scene, and he is looking at it. */
  tune: play("claude", "fast", "low"),
  /** He is still talking. It stays open for as long as he goes through his scenes. */
  card: play("claude", "fast", "low"),
  /** The director talks to him over the whole app. In the trial he was right in 60 of 60. */
  splicey: play("claude", "writer", "low", "images", "tools"),
  /** Says which scenes need a second take. */
  planner: play("claude", "writer", "low"),
  /** Looks at the takes of one shot. */
  critic: play("claude", "writer", "medium", "images"),
  notes: play("claude", "writer", "medium"),
  coldViewer: play("codex", "fast", "medium", "images"),
  continuity: play("claude", "writer", "medium", "images"),
  brandAndClaims: play("codex", "fast", "medium", "images"),
  rightsAndLikeness: play("claude", "fast", "medium", "images"),
  soundOff: play("codex", "fast", "medium", "images"),
  pace: play("claude", "writer", "medium", "images"),
} satisfies Record<string, Played>;

export type Role = keyof typeof MODELS;

/** The studio's own writers, one from each provider that is switched on today. */
export const HOUSE: readonly Played[] = [MODELS.writerClaude, MODELS.writerCodex, MODELS.writerGemini];

/** Somebody the director chose to write or to choose, whoever it is. Nobody when they can't do it. */
export async function writerAt(provider: string, signal: AbortSignal, model = ""): Promise<Played | undefined> {
  const house = HOUSE.find((one) => one.provider === provider);
  if (house) return { ...house, model: model || house.model };
  if (!hasCapability(provider, "text") || !hasCapability(provider, "json")) return undefined;
  return { provider, model: model || (await modelAt(provider, signal)), effort: "medium" };
}

/** What a provider writes with. Of what the director installed on this machine it is the first that the program there lists. */
async function modelAt(provider: string, signal: AbortSignal): Promise<string> {
  const listed = getProvider(provider)?.models?.writer;
  if (listed) return listed;
  const { models } = await adapterFor(provider);
  const [first] = (await models?.installed?.(signal)) ?? [];
  if (!first) throw new AgentError("signIn", `${toolName(provider)} has no model yet. Download one there first.`);
  return first;
}

/** Who really gets a question. In a job that stays on this machine that is the model on it, whoever usually does this. */
export async function whoAnswers(model: Model, signal: AbortSignal): Promise<Model> {
  const held = heldTo();
  if (!held || isLocalProvider(providerIn(model))) return model;
  checkStays(held.provider ?? providerIn(model));
  const own = held.provider === undefined ? undefined : await writerAt(held.provider, signal);
  if (!own) throw new AgentError("broken", "This has to stay on this computer, and no model here can do it.");
  return { ...own, effort: model.effort };
}

/** Who is asked, in order: this one, and then every other house writer who can do as much. Nobody stands in for a model on this machine. */
export function withStandIns(first: Model, ...needs: Capability[]): Model[] {
  if (heldTo()) return [first];
  const provider = providerIn(first);
  return [first, ...HOUSE.filter((one) => one.provider !== provider && needs.every((need) => hasCapability(one.provider, need)))];
}
