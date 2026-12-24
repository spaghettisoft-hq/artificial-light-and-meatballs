import { useMemo } from "react";
import type { Drop } from "../media";
import { useIncoming, useSelect, useStore } from "../store";
import { pictureUrlOf } from "./Artwork";
import { type PictureLook, useLooks } from "./look";
import { bringIn } from "./bring-in";
import type { FrameFacts } from "./PictureSource";

export type Chosen = {
  /** Nothing while the file is still on its way. */
  id?: string;
  url: string;
  look?: PictureLook | undefined;
};

/** The picture a project starts with: the last one that was added to it, from the moment it lands. */
export function useStartPicture(projectId: string): Chosen | undefined {
  const coming = useIncoming().find((each) => each.projectId === projectId && each.goal.to === "references" && each.mime.startsWith("image/"));
  const stored = useSelect((store) => {
    const newest = store.list("reference", projectId).findLast(({ data }) => store.get("asset", data.assetId)?.data.media === "image");
    return newest?.data.assetId;
  });
  const storedUrl = useSelect((store) => pictureUrlOf(store, stored));
  const url = coming?.picture || storedUrl;
  const look = useLooks(url ? [url] : [])(url);
  const id = coming ? coming.assetId : stored;
  return useMemo(() => (url ? { url, look, ...(id && { id }) } : undefined), [url, look, id]);
}

/** Where a dropped or chosen picture goes at the start: into the project's references, where the options find it. */
export function useAddPicture(projectId: string): { files: (files: readonly File[]) => void; asset: (id: string, sources?: string[]) => void; frame: (file: File, facts: FrameFacts) => void; drop: (drop: Drop) => void; clear: () => void } {
  const store = useStore();
  return useMemo(() => {
    /** The last thing he chose counts. One that is still on its way would come back by itself. */
    let turn = 0;
    const next = (): number => {
      for (const { id, goal, mime, ...each } of store.uploads.incoming()) {
        if (each.projectId === projectId && goal.to === "references" && mime.startsWith("image/")) store.uploads.cancel(id);
      }
      return ++turn;
    };
    const send = (file: File, facts: Partial<FrameFacts> = {}) => {
      next();
      void store.uploads.add([file], { projectId, silentOnly: false, goal: { to: "references" }, ...facts });
    };
    const files = (added: readonly File[]) => {
      const image = added.find(({ type }) => type.startsWith("image/"));
      if (image) send(image);
      else if (added.length > 0) store.say("That isn’t a picture. A frame from a film works too.");
    };
    const asset = (assetId: string, sources?: string[]) => {
      const found = store.get("asset", assetId);
      if (found?.data.media !== "image") return;
      const mine = next();
      void bringIn(store, projectId, assetId, sources).then((own) => {
        if (!own || mine !== turn) return;
        if ("file" in own) send(own.file, own.facts);
        else store.change("Choose a picture", (tx) => tx.create("reference", { projectId, data: { assetId: own.id, title: found.data.name, borrow: "" } }));
      });
    };
    const clear = () => {
      next();
      store.change("Take the picture out", (tx) => {
        for (const { id, data } of store.list("reference", projectId)) if (store.get("asset", data.assetId)?.data.media === "image") tx.delete(id);
      });
    };
    return { files, asset, frame: send, clear, drop: (drop) => (drop.carried?.kind === "asset" && drop.carried.ids[0] ? asset(drop.carried.ids[0]) : files(drop.files)) };
  }, [store, projectId]);
}
