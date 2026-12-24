import { type Drop, hasDrop, readDrop } from "../../media";

type Places = {
  /** Shows where it would land, or stops showing it. Returns that place. */
  aim: (clientX: number | null) => number;
  drop: (drop: Drop, place: number) => void;
};

/** Lets files and things from the library fall between two shots. */
export function listenForDrops(root: HTMLElement, { aim, drop }: Places): () => void {
  const listening = new AbortController();
  const { signal } = listening;
  root.addEventListener(
    "dragover",
    (event) => {
      if (!event.dataTransfer || !hasDrop(event.dataTransfer)) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = "copy";
      aim(event.clientX);
    },
    { signal },
  );
  root.addEventListener("dragleave", () => aim(null), { signal });
  root.addEventListener(
    "drop",
    (event) => {
      if (!event.dataTransfer || !hasDrop(event.dataTransfer)) return;
      event.preventDefault();
      event.stopPropagation();
      const place = aim(event.clientX);
      aim(null);
      drop(readDrop(event.dataTransfer), place);
    },
    { signal },
  );
  return () => listening.abort();
}
