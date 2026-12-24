import "./idea.css";
import { useSyncExternalStore } from "react";
import { useTalking } from "../memo";
import { useSelect, useStore } from "../store";
import { Button } from "../ui";
import { hasNewIdea, isLoneRound, isWriting, leaveIt, writeAgain } from "./changed";
import { ideaBox } from "./said";

/** Every field with a film's idea has this name. */
export const IDEA_LABEL = "The idea";

const subscribe = (listener: () => void) => {
  document.addEventListener("focusin", listener);
  document.addEventListener("focusout", listener);
  return () => {
    document.removeEventListener("focusin", listener);
    document.removeEventListener("focusout", listener);
  };
};
/** He is still at it, and a question would only be in his way. */
const isInIdea = (): boolean => document.hasFocus() && document.activeElement?.getAttribute("aria-label") === IDEA_LABEL;

/** Asks once, wherever the writers' work shows, whether they should write again after he changed his idea. Nothing starts by itself. */
export function IdeaChanged({ projectId }: { projectId: string }) {
  const store = useStore();
  const isNew = useSelect((each) => hasNewIdea(each, projectId));
  const isGoing = useSelect((each) => isWriting(each, projectId));
  const isBusy = useSyncExternalStore(subscribe, isInIdea, () => false);
  const isLone = useSelect((each) => isLoneRound(each, projectId));
  // What he said may still be on its way into it, and they would begin without that.
  const { phase, waiting } = useTalking(ideaBox(projectId));
  if (!isNew || isBusy || phase !== "off" || waiting > 0) return null;
  return (
    <div className="idea-changed" role="group" aria-label="The idea has changed">
      <p>
        <strong>You changed the idea after the writers began.</strong> {isLone ? "They are still writing about the one from before. Once they are done they can write again." : isGoing ? "They are still writing about the one from before." : "Their work is about the one from before, and it stays."}
      </p>
      <span>
        <Button look="quiet" onClick={() => leaveIt(store, projectId)}>
          Leave it
        </Button>
        {!isLone && (
          <Button look="primary" onClick={() => void writeAgain(store, projectId)}>
            Write again
          </Button>
        )}
      </span>
    </div>
  );
}
