import { useEffect, useState } from "react";
import { useSelect, useStore } from "../store";
import { approvedAt, driftOf } from "../story/drift";

/** The name of a cut that changed a scene after it was approved, for a word on its card. */
export function useDrift(sceneId: string): string | null {
  const store = useStore();
  const cut = useSelect((each) => pick(each.get("scene", sceneId), (scene) => driftOf(each, scene)?.cut));
  const changedAt = useSelect((each) => pick(each.get("scene", sceneId), (scene) => driftOf(each, scene)?.at));
  const status = useSelect((each) => each.get("scene", sceneId)?.data.status);
  const [approved, setApproved] = useState<string | null>(null);
  useEffect(() => {
    const scene = store.get("scene", sceneId);
    if (!scene || changedAt === null) return undefined;
    let isGone = false;
    approvedAt(store, scene).then(
      (at) => !isGone && setApproved(at),
      // Offline it says nothing, which is better than a wrong warning.
      () => undefined,
    );
    return () => {
      isGone = true;
    };
  }, [store, sceneId, changedAt, status]);
  return cut !== null && changedAt !== null && approved !== null && changedAt > approved ? cut : null;
}

const pick = <T, R>(value: T | undefined, read: (value: T) => R | undefined): R | null => (value === undefined ? null : (read(value) ?? null));
