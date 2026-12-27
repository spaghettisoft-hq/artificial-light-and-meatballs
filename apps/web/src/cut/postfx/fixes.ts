import { useEffect } from "react";
import * as z from "zod/mini";
import { startWork, useWork, type Work } from "../../crew/jobs";
import { type DataOf, type EngineInputs, fxFiles, type FxStack, newId, postFxResult, type PostFxResult } from "../../protocol";
import { type Store, useStore } from "../../store";
import { keepLocal, keysLocal, readLocal } from "../../store/local";
import type { Desk } from "../desk";
import { replaceFile } from "../edit/moves";
import type { Cut } from "../edit/shots";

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

/** Which clip of which cut something is for. He asked for it on that very clip, so it goes there by itself. */
const place = z.object({ projectId: z.string(), cutId: z.string(), sectionId: z.string(), assetId: z.string() });
type Place = z.infer<typeof place>;

/**
 * What still has to go into a cut, each under the job that makes it. It is on this device, so it finds its way after a reload as well.
 * Once it is there, or never will be, its key is gone, and that is what keeps an undo from being undone.
 */
const KEY = "alm.landing.";

function waitingIn(projectId: string): Map<string, Place> {
  const waiting = new Map<string, Place>();
  for (const key of keysLocal(KEY)) {
    try {
      const read = place.safeParse(JSON.parse(readLocal(key) ?? "null")).data;
      if (read?.projectId === projectId) waiting.set(key.slice(KEY.length), read);
    } catch {
      keepLocal(key, null);
    }
  }
  return waiting;
}

/** Has the worker put them on, on this computer and for nothing. */
export function fix(store: Store, projectId: string, input: EngineInputs["postfx"]): string {
  const id = newId();
  const [assetId, { cutId, sectionId, preview = "normal" }] = [baseOf(input), input];
  // Before anybody is asked, or an app that closes in between would have a clip that nobody knows a place for.
  if (cutId && sectionId && assetId && preview === "normal") keepLocal(KEY + id, JSON.stringify({ projectId, cutId, sectionId, assetId } satisfies Place));
  return startWork(store, "postfx", projectId, input, id);
}

type Next = { type: "wait" } | { type: "forget" } | { type: "land"; made: string; asset: AssetData };

/** What becomes of one, by what is known now. It only ever goes onto the clip it was made from, in the cut that he saw it in. */
export function nextFor(store: Store, id: string, { projectId, cutId, sectionId, assetId }: Place): Next {
  const cut = store.get("cut", cutId);
  const shownIn = (one: Cut | undefined): string | undefined => {
    const section = one?.data.sections.find((each) => each.id === sectionId);
    return section && section.type !== "card" ? section.assetId : undefined;
  };
  // He took the clip out, showed another one there, or the cut is gone.
  if (shownIn(cut) !== assetId) return cut || store.hasProject(projectId) ? { type: "forget" } : { type: "wait" };
  const job = store.get("job", id)?.data;
  if (job && ["failed", "cancelled"].includes(job.status)) return { type: "forget" };
  const result = job?.status === "succeeded" ? postFxResult.safeParse(job.result).data : undefined;
  // A page that starts from nothing hears of no finished job. The take that came of it says as much.
  const made = result ? result.assetId : store.list("take", projectId).find(({ data }) => data.jobId === id)?.data.assetId;
  if (!made) return job?.status === "succeeded" ? { type: "forget" } : { type: "wait" };
  // From another tab, or before this device lost the note of it.
  if (store.list("cut", projectId).some((one) => one.data.parentId === cutId && shownIn(one) === made)) return { type: "forget" };
  const asset = store.get("asset", made)?.data;
  // Until ALM has looked at it, nobody knows how long it is, and there is nothing to show.
  return asset?.derived.proxy && (asset.media !== "video" || asset.frames) ? { type: "land", made, asset } : { type: "wait" };
}

/** Puts finished ones into the cut, also when the drawer or the whole page was closed meanwhile. One whose clip isn't there any more only lies ready. */
export function useLanding(desk: Desk, projectId: string): void {
  const store = useStore();
  useEffect(() => {
    const land = (): void => {
      for (const [id, wanted] of waitingIn(projectId)) {
        const next = nextFor(store, id, wanted);
        // Another version of the cut is on the table. It goes into its own, once that is there again.
        if (next.type === "wait" || (next.type === "land" && desk.cut?.id !== wanted.cutId)) continue;
        // Before the change, because everybody hears of that at once, and this too. So no other tab does it as well.
        keepLocal(KEY + id, null);
        // It is one step, undo takes it back, and an approved cut goes on in a new version.
        if (next.type === "land") desk.change("Fix a clip with effects", (edit) => replaceFile(edit, wanted.sectionId, next.made, next.asset));
      }
    };
    land();
    const stops = [store.subscribe(land), desk.subscribe(land)];
    return () => stops.forEach((stop) => stop());
  }, [desk, store, projectId]);
}
