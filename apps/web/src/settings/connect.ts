import type { ProviderInfo } from "../protocol/providers";
import type { ModelStanding } from "../protocol/settings";
import type { Connections } from "../store/providers";
import { capOf, hasKey } from "./connections";

/** One thing the director does before ALM can work with somebody. Which ones there are comes from their entry in the registry alone. */
export type ConnectStep = { kind: "signIn" | "key" | "cap" | "run"; words: string };

/** What it takes to connect somebody, in order. */
export function connectStepsOf({ label, auth, billing }: ProviderInfo): ConnectStep[] {
  const first: Record<ProviderInfo["auth"]["kind"], ConnectStep> = {
    apiKey: { kind: "key", words: `Paste an API key for ${label}` },
    none: { kind: "run", words: `Start ${label} on this computer, with a model in it` },
    cli: { kind: "signIn", words: `Sign in to ${label} on this computer` },
    inAppLogin: { kind: "signIn", words: `Sign in to ${label} on this computer` },
  };
  return [first[auth.kind], ...(billing === "metered" ? [{ kind: "cap", words: "Set the most it may cost in a month" } as const] : [])];
}

/** What the page can know about a provider when it asks nobody new. */
export type Heard = { connections: Connections; model: ModelStanding | undefined };

/** One that stopped halfway last time is signed in all the same. */
export const isSignedIn = (model: ModelStanding | undefined): boolean => model?.state === "ready" || model?.state === "broken";

/** Whether this step is behind them. A sign-in counts once the worker has seen it. */
export function isStepDone({ kind }: ConnectStep, info: ProviderInfo, { connections, model }: Heard): boolean {
  switch (kind) {
    case "key":
      return hasKey(connections, info);
    case "cap":
      return (capOf(connections, info.id)?.remainingHundredths ?? 0) > 0;
    case "signIn":
      return isSignedIn(model);
    case "run":
      return model?.state === "ready";
  }
}

export const isConnected = (info: ProviderInfo, heard: Heard): boolean => connectStepsOf(info).every((step) => isStepDone(step, info, heard));
