import { useEffect, useRef } from "react";
import { go, usePlace } from "../shell/router";
import { useSelect } from "../store";

/**
 * Opens the first steps by itself, at most once for each launch: on Home, in a studio that has never had them and
 * had no film when the app opened. A studio whose last film was deleted a moment ago is no new one.
 */
export function useFirstRun(): void {
  const place = usePlace();
  const isHome = place.kind === "page" && place.page === "home";
  /** Undefined until the studio has said what it has. */
  const isNew = useSelect((store) => (store.settings.told === null || store.cursor === null ? undefined : store.settings.now.onboarding === null && store.list("project").length === 0));
  const wasNew = useRef<boolean>(undefined);
  useEffect(() => {
    if (isNew === undefined) return;
    wasNew.current ??= isNew;
    if (!wasNew.current || !isNew || !isHome) return;
    wasNew.current = false;
    go("/welcome", { replace: true });
  }, [isNew, isHome]);
}
