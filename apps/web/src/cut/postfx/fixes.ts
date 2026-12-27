import { useEffect } from "react";
import { isGoing, startWork, useWork, type Work } from "../../crew/jobs";
import { type DataOf, type EngineInputs, fxFiles, type FxStack, postFxResult, type PostFxResult } from "../../protocol";
import { type Store, useStore } from "../../store";
import type { Desk } from "../desk";
import { swap } from "../edit/moves";

type AssetData = DataOf<"asset">;

/** Effects that were asked for on one file, from the moment he asked. */
export type Fix = { id: string; input: EngineInputs["postfx"]; work: Work; result: PostFxResult | undefined };

const baseOf = ({ stack }: EngineInputs["postfx"]): string | undefined => fxFiles(stack.nodes)[0];

/** Everything that was asked for on this file, the newest last. */
export function useFixes(projectId: string, assetId: string): Fix[] {
  return useWork("postfx", projectId).flatMap((work) => {
    const input = work.input as EngineInputs["postfx"];
    return baseOf(input) === assetId ? [{ id: work.id, input, work, result: work.status === "succeeded" ? postFxResult.safeParse(work.result).data : undefined }] : [];
  });
}

export const refOf = (fixes: readonly Fix[]): FxStack["ref"] | undefined => fixes.at(-1)?.input.stack.ref;

/** What still has to go into a cut, by the job that makes it. He asked for it on that very clip, so it goes there by itself. */
const landing = new WeakMap<Store, Map<string, Place>>();
function landingIn(store: Store): Map<string, Place> {
  const known = landing.get(store) ?? new Map<string, Place>();
  landing.set(store, known);
  return known;
}

/** Has the worker put them on, on this computer and for nothing. */
export function fix(store: Store, projectId: string, input: EngineInputs["postfx"]): string {
  const id = startWork(store, "postfx", projectId, input);
  const assetId = baseOf(input);
  if (input.sectionId && assetId && !input.preview) landingIn(store).set(id, { sectionId: input.sectionId, assetId });
  return id;
}

type Place = { sectionId: string; assetId: string };

/** What the cut would show there, once ALM has looked at the new file. Nothing until then, and nothing when he swapped the clip himself meanwhile. */
function readyFor(desk: Desk, store: Store, { sectionId, assetId }: Place, made: string): AssetData | undefined {
  const asset = store.get("asset", made)?.data;
  const shown = desk.cut?.data.sections.find(({ id }) => id === sectionId);
  if (!asset?.derived.proxy || (asset.media === "video" && !asset.frames) || !shown || shown.type === "card" || shown.assetId !== assetId) return undefined;
  return asset;
}

/** Puts finished ones into the cut, also when the drawer is closed by then. One whose clip isn't there any more only lies ready. */
export function useLanding(desk: Desk, projectId: string): void {
  const store = useStore();
  const work = useWork("postfx", projectId);
  useEffect(() => {
    const land = (): void => {
      const waiting = landingIn(store);
      for (const { id, status, result } of work) {
        const place = waiting.get(id);
        if (!place || isGoing({ id, status } as Work)) continue;
        const made = status === "succeeded" ? postFxResult.safeParse(result).data?.assetId : undefined;
        const asset = made && readyFor(desk, store, place, made);
        if (made && !asset) continue;
        // Before the change, because everybody hears of that at once, and this too.
        waiting.delete(id);
        // It is one step, undo takes it back, and an approved cut goes on in a new version.
        if (asset) desk.change("Fix a clip with effects", (edit) => swap(edit, place.sectionId, made, asset, desk.fps));
      }
    };
    land();
    return store.subscribe(land);
  }, [desk, store, work]);
}
