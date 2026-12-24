import { useMemo } from "react";
import { useIncoming, useSelect, useStore } from "../store";
import { type PictureLook, useLooks } from "./look";
import { bringIn } from "./bring-in";
import type { FrameFacts } from "./PictureSource";
import { putPicture } from "./put-picture";
import { editVersion, siblingsOf } from "./versions";

export type SwapPicture = {
  files: (files: readonly File[]) => void;
  asset: (id: string, sources?: string[]) => void;
  frame: (file: File, facts: FrameFacts) => void;
  /** Takes the picture off. */
  clear: () => void;
};

/**
 * Puts another picture on a version, or none. A file knows where it is headed, so a reload doesn't lose it on
 * the way. The last thing he chose counts, so whatever was still coming for any size of this version stops.
 */
export function useSwapPicture(projectId: string, cutId: string): SwapPicture {
  const store = useStore();
  return useMemo(() => {
    let turn = 0;
    const next = (): number => {
      const sizes = siblingsOf(store, cutId);
      for (const { id, goal } of store.uploads.incoming()) if (goal.to === "picture" && sizes.has(goal.cutId)) store.uploads.cancel(id);
      return ++turn;
    };
    const asset = async (id: string, sources?: string[]) => {
      if (store.get("asset", id)?.data.media !== "image") return;
      const mine = next();
      const own = await bringIn(store, projectId, id, sources);
      if (!own || mine !== turn) return;
      if ("file" in own) send(own.file, own.facts);
      else await putPicture(store, cutId, own.id, { isWanted: () => mine === turn });
    };
    const send = (file: File, facts: Partial<FrameFacts> = {}) => {
      next();
      void store.uploads.add([file], { projectId, silentOnly: false, goal: { to: "picture", cutId }, ...facts });
    };
    const files = (added: readonly File[]) => {
      const image = added.find(({ type }) => type.startsWith("image/"));
      if (image) send(image);
      else if (added.length > 0) store.say("That isn’t a picture. A frame from a film works too.");
    };
    const clear = () => {
      next();
      editVersion(store, cutId, ({ picture: _old, ...now }) => now, "Take the picture off");
    };
    return { files, asset: (id, sources) => void asset(id, sources), frame: send, clear };
  }, [store, projectId, cutId]);
}

/** A new picture for this version that the studio doesn't have yet, so it shows at once in every size, offline too. */
export function useComingPicture(cutId: string): { url: string; look: PictureLook | undefined } | undefined {
  const sizes = useSelect((store) => [...siblingsOf(store, cutId)]);
  const url = useIncoming().find(({ goal }) => goal.to === "picture" && sizes.includes(goal.cutId))?.picture;
  const look = useLooks(url ? [url] : [])(url);
  return url ? { url, look } : undefined;
}
