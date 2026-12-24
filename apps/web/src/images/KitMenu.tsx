import { useCallback, useRef, useState } from "react";
import { MarkOf } from "../products/Mark";
import { Button, MenuList } from "../ui";
import { Palette } from "../ui/icons";
import type { KitChoice } from "./use-kit";

/** The brand it is made with, by name. With only one in the studio, a press puts it on or takes it off. */
export function KitMenu({ choice: { kit, kits, choose } }: { choice: KitChoice }) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const [only] = kits;
  if (!only) return null;
  const hasOne = kits.length === 1;
  return (
    <>
      <Button
        ref={button}
        look="quiet"
        icon={kit ? <MarkOf id={kit.id} /> : <Palette />}
        {...(hasOne ? { "aria-pressed": kit !== undefined } : { "aria-haspopup": "menu", "aria-expanded": open })}
        onClick={() => (hasOne ? choose(kit ? null : only) : setOpen((was) => !was))}
      >
        {kit?.data.name ?? "No brand"}
      </Button>
      <MenuList
        open={open}
        onClose={useCallback(() => setOpen(false), [])}
        anchor={button}
        label="Brand"
        items={[
          ...kits.map((each) => ({ id: each.id, label: each.data.name || "Unnamed", icon: <MarkOf id={each.id} />, checked: each.id === kit?.id, onSelect: () => choose(each) })),
          { id: "none", label: "No brand", divide: true, checked: !kit, onSelect: () => choose(null) },
        ]}
      />
    </>
  );
}
