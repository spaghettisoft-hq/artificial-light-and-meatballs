import type { Model } from "./types.ts";

/** Which model plays which part. One line each. `pick-model --list` shows what else there is. */
export const MODELS = {
  writerClaude: { vendor: "anthropic", model: "claude-opus-5-5", effort: "medium" },
  writerCodex: { vendor: "openai", model: "gpt-6.2-astra", effort: "medium" },
  writerGemini: { vendor: "google", model: "gemini-4-neon", effort: "low" },
  script: { vendor: "anthropic", model: "claude-opus-5-5", effort: "low" },
  alternates: { vendor: "anthropic", model: "claude-sonnet-5-5", effort: "low" },
  memeSituation: { vendor: "anthropic", model: "claude-opus-5-5", effort: "low" },
  memeDialogue: { vendor: "openai", model: "gpt-6.2-astra", effort: "low" },
  memeWrong: { vendor: "anthropic", model: "claude-opus-5-5", effort: "low" },
  /** It only hands the words to the drawing tool. */
  drawing: { vendor: "openai", model: "gpt-6.2-sol", effort: "low" },
  /** Says what a photo of somebody shows. The director lets photos go to ChatGPT, and to nobody else who writes. */
  photo: { vendor: "openai", model: "gpt-6.2-sol", effort: "low" },
  /** Who somebody is, from their picture. It is read in every film they are in. */
  character: { vendor: "anthropic", model: "claude-opus-5-5", effort: "medium" },
  /** Holds two pictures side by side and says whether it is the same person. */
  sameness: { vendor: "anthropic", model: "claude-opus-5-5", effort: "low" },
  /** Fills in what a workspace's book doesn't say. Every writer believes it afterwards. */
  book: { vendor: "anthropic", model: "claude-opus-5-5", effort: "medium" },
  crew: { vendor: "anthropic", model: "claude-sonnet-5-5", effort: "medium" },
  /** One scene, and he is looking at it. */
  tune: { vendor: "anthropic", model: "claude-sonnet-5-5", effort: "low" },
  /** He is still talking. It stays open for as long as he goes through his scenes. */
  card: { vendor: "anthropic", model: "claude-sonnet-5-5", effort: "low" },
  /** The director talks to him over the whole app. In the trial he was right in 60 of 60. */
  splicey: { vendor: "anthropic", model: "claude-opus-5-5", effort: "low" },
  /** Says which scenes need a second take. */
  planner: { vendor: "anthropic", model: "claude-opus-5-5", effort: "low" },
  /** Looks at the takes of one shot. */
  critic: { vendor: "anthropic", model: "claude-opus-5-5", effort: "medium" },
  notes: { vendor: "anthropic", model: "claude-opus-5-5", effort: "medium" },
  coldViewer: { vendor: "openai", model: "gpt-6.2-sol", effort: "medium" },
  continuity: { vendor: "anthropic", model: "claude-opus-5-5", effort: "medium" },
  brandAndClaims: { vendor: "openai", model: "gpt-6.2-sol", effort: "medium" },
  rightsAndLikeness: { vendor: "anthropic", model: "claude-sonnet-5-5", effort: "medium" },
  soundOff: { vendor: "openai", model: "gpt-6.2-sol", effort: "medium" },
  pace: { vendor: "anthropic", model: "claude-opus-5-5", effort: "medium" },
} as const satisfies Record<string, Model>;

export type Role = keyof typeof MODELS;
