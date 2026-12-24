import { useCallback, useRef, useState } from "react";
import { Picker } from "../library/Picker";
import type { Media } from "../library/search";
import { useStore } from "../store";
import { bringToKit } from "./bring-to-kit";
import { IconButton } from "../ui";
import { Plus } from "../ui/icons";

type AddFileProps = { label: string; media?: Media; chosen: readonly string[]; onAdd: (assetId: string) => void };

/** A plus that opens the picker. */
export function AddFile({ label, media, chosen, onAdd }: AddFileProps) {
  const store = useStore();
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  // A new file is picked when it arrives, and the kit may have changed by then.
  const latest = useRef(onAdd);
  latest.current = onAdd;
  return (
    <>
      <IconButton ref={anchor} className="kit-add" label={label} icon={<Plus />} aria-expanded={open} onClick={() => setOpen((was) => !was)} />
      <Picker
        open={open}
        onClose={useCallback(() => setOpen(false), [])}
        anchor={anchor}
        label={label}
        kinds={["asset"]}
        projectId={null}
        {...(media && { media })}
        chosen={chosen}
        onPick={({ ids: [id] }) => {
          setOpen(false);
          if (!id || chosen.includes(id)) return;
          // One from a film is copied, because a kit is in no film.
          void bringToKit(store, id, (own) => latest.current(own));
        }}
      />
    </>
  );
}
