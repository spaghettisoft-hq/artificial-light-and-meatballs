import "../cast/cast.css";
import { useCallback, useRef, useState } from "react";
import { Portrait } from "../cast/Portraits";
import { Picker } from "../library/Picker";
import { same, useSelect } from "../store";
import { IconButton } from "../ui";
import { Plus, X } from "../ui/icons";

type CompanyProps = {
  kind: "character" | "set";
  ids: readonly string[];
  readOnly: boolean;
  onChange: (label: string, ids: string[]) => void;
};

const WORDS = {
  character: { add: "Add somebody", took: (name: string) => `Take ${name} out of the cast`, edit: "Change the cast" },
  set: { add: "Add a place", took: (name: string) => `Take ${name} out of its places`, edit: "Change its places" },
};

/** Who is usually in it, or where it usually plays. Each one leads to their own page. */
export function Company({ kind, ids, readOnly, onChange }: CompanyProps) {
  const all = useSelect((store) => ids.flatMap((id) => (kind === "character" ? store.get("character", id) : store.get("set", id)) ?? []), same);
  const [open, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const words = WORDS[kind];
  const close = useCallback(() => setOpen(false), []);
  return (
    <div className="kit-company" data-kind={kind}>
      <ul>
        {all.map((one) => (
          <li key={one.id}>
            <Portrait subject={one} />
            {!readOnly && <IconButton label={words.took(one.data.name || "this one")} icon={<X />} onClick={() => onChange(words.edit, ids.filter((id) => id !== one.id))} />}
          </li>
        ))}
        {!readOnly && (
          <li className="kit-company-new">
            <IconButton ref={anchor} className="kit-add" label={words.add} icon={<Plus />} aria-expanded={open} onClick={() => setOpen((was) => !was)} />
            <Picker
              open={open}
              onClose={close}
              anchor={anchor}
              label={words.add}
              kinds={[kind]}
              {...(kind === "set" && { category: "location" as const })}
              projectId={null}
              chosen={ids}
              onPick={({ ids: picked }) => onChange(words.edit, [...new Set([...ids, ...picked])])}
            />
          </li>
        )}
      </ul>
    </div>
  );
}
