import { type DragEvent, useRef, useState } from "react";
import * as z from "zod/mini";

const carried = z.object({ kind: z.enum(["asset", "character", "set"]), ids: z.array(z.string()) });

/** Things from the library, on their way to somewhere else in ALM. */
export type Carried = z.infer<typeof carried>;

/** What landed: files from outside, or things from the library. */
export type Drop = { files: File[]; carried: Carried | null };

const TYPE = "application/x-alm";

/** Call from `onDragStart`. Any `useDropTarget` in the app can take it. */
export function carry(transfer: DataTransfer, what: Carried, name: string): void {
  transfer.setData(TYPE, JSON.stringify(what));
  transfer.setData("text/plain", name);
  transfer.effectAllowed = "copy";
}

export function readDrop(transfer: DataTransfer): Drop {
  return { files: [...transfer.files], carried: readCarried(transfer.getData(TYPE)) };
}

function readCarried(text: string): Carried | null {
  if (!text) return null;
  // Another page can use this type too, so it is checked like anything else from outside.
  try {
    return carried.parse(JSON.parse(text));
  } catch {
    return null;
  }
}

type Wants = "files" | "carried" | "both";

const isWanted = ({ types }: DataTransfer, wants: Wants) =>
  (wants !== "carried" && types.includes("Files")) || (wants !== "files" && types.includes(TYPE));

/** Whether something ALM can take is being dragged. What it is stays hidden until it is dropped. */
export const hasDrop = (transfer: DataTransfer): boolean => isWanted(transfer, "both");

/** Makes any element a place to drop. Spread `target` on it. The innermost one takes the drop. */
export function useDropTarget(onDrop: (drop: Drop) => void, wants: Wants = "both") {
  const [over, setOver] = useState(false);
  // Entering a child leaves its parent, so this counts instead of trusting either event.
  const depth = useRef(0);
  const step = (event: DragEvent, by: number) => {
    if (!isWanted(event.dataTransfer, wants)) return;
    event.stopPropagation();
    depth.current = Math.max(0, depth.current + by);
    setOver(depth.current > 0);
  };
  const target = {
    onDragEnter: (event: DragEvent) => step(event, 1),
    onDragLeave: (event: DragEvent) => step(event, -1),
    onDragOver: (event: DragEvent) => {
      if (!isWanted(event.dataTransfer, wants)) return;
      event.preventDefault();
      event.stopPropagation();
      event.dataTransfer.dropEffect = "copy";
    },
    onDrop: (event: DragEvent) => {
      if (!isWanted(event.dataTransfer, wants)) return;
      event.preventDefault();
      event.stopPropagation();
      depth.current = 0;
      setOver(false);
      onDrop(readDrop(event.dataTransfer));
    },
  };
  return { over, target };
}
