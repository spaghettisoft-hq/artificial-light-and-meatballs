import type { Onboarding } from "../protocol/settings";
import { go } from "../shell/router";
import type { Store } from "../store";

/** Whether there is a first run to go back to. */
export const isUnfinished = (onboarding: Onboarding | null): boolean => onboarding !== null && onboarding.status !== "done";

/** Back to the step they left, from Home or from Settings. */
export function continueSetup(store: Store): void {
  const { onboarding } = store.settings.now;
  if (onboarding && onboarding.status !== "open") store.settings.change({ onboarding: { ...onboarding, status: "open" } });
  go("/welcome");
}
