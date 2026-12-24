import { useEffect } from "react";
import { here, onPlace } from "../shell/router";
import { useStore } from "../store";
import { VoiceKeeper } from "./keeper";

/** Gives the lines of the project on screen a voice, and keeps it up with his typing. */
export function useVoices(projectId: string, isWanted: boolean): void {
  const store = useStore();
  useEffect(() => {
    if (!isWanted) return undefined;
    const keeper = new VoiceKeeper(store, projectId, {
      beatId: () => {
        const place = here();
        return place.kind === "project" ? place.at.beat : undefined;
      },
      typing: () => {
        const { kind, id, field } = document.activeElement?.closest<HTMLElement>("[data-field]")?.dataset ?? {};
        return kind === "beat" && id && field ? { beatId: id, field } : null;
      },
    });
    const stop = onPlace(keeper.look);
    // Leaving a line finishes it, and there is no reason to wait any longer.
    document.addEventListener("focusout", keeper.look);
    return () => {
      stop();
      document.removeEventListener("focusout", keeper.look);
      keeper.close();
    };
  }, [store, projectId, isWanted]);
}
