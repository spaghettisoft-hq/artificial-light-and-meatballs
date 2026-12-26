import { isGoing, useWork } from "../crew/jobs";

/**
 * The view of Script that shows whoever writes right now, or nothing while nobody does. A round without a run is only
 * pitches, and those have a page of their own.
 */
export function useAtWork(projectId: string): { view: "pitches" | undefined } | undefined {
  const pitching = useWork("pitch", projectId).filter(isGoing);
  const isWriting = useWork("write", projectId).some(isGoing);
  if (!isWriting && pitching.length === 0) return undefined;
  return { view: isWriting || pitching.some(({ input }) => typeof input.run === "string") ? undefined : "pitches" };
}
