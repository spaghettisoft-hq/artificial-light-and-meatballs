import { useEffect } from "react";
import { openBox } from "../memo/landing";
import { joinWords } from "../memo/spoken";
import { useStore } from "../store";
import { bringBack, ideaBox, keepSaid } from "./said";

/**
 * Words he said into a film's idea can come once he has left its page. They go to the end of it all the same,
 * wherever in the film he is. Put it before the rooms, so that the page itself comes first while it is there.
 */
export function LateWords({ projectId }: { projectId: string }) {
  const store = useStore();
  useEffect(() => {
    bringBack(store, projectId);
    return openBox(ideaBox(projectId), ({ text }) => {
      const project = store.get("project", projectId);
      if (!project) return false;
      // One that began as a link or a picture has none yet.
      const { idea = "" } = project.data;
      const all = joinWords(idea, text, "").text;
      store.change("Say the idea", (tx) => tx.patch("project", projectId, { idea: all }));
      return keepSaid(store, projectId, idea, all);
    });
  }, [store, projectId]);
  return null;
}
