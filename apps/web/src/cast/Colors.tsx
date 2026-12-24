import { useCallback, useRef, useState } from "react";
import type { EntityOf } from "../protocol";
import { DraftText } from "../shell/DraftText";
import { useSelect, useStore } from "../store";
import { IconButton, Popover } from "../ui";
import { X } from "../ui/icons";
import { ColorFinder } from "./ColorFinder";
import { usualOutfit } from "./wardrobe";
import { BlankPart, Part } from "./Part";
import { viewsOf } from "./sheet";
import { useInLook } from "./in-look";

/** The colors they are made of, picked from the approved front view. */
export function Colors({ character: { id, data } }: { character: EntityOf<"character"> }) {
  const store = useStore();
  const inLook = useInLook(id);
  const { colors = [] } = data;
  const front = useSelect((each) => each.get("asset", viewsOf(data).find(({ place }) => place === "front")?.assetId));
  const [isFinding, setFinding] = useState(false);
  const close = useCallback(() => setFinding(false), []);
  const anchor = useRef<HTMLElement>(null);
  const write = (label: string, next: typeof colors) => store.change(label, (tx) => tx.patch("character", id, inLook({ colors: next })));
  const find = (beside: HTMLElement) => {
    anchor.current = beside;
    setFinding(true);
  };
  const nextName = () => {
    const names = ["Skin", "Hair", usualOutfit(data)?.name || "Outfit", ...colors.map((_, index) => `Color ${index + 4}`)];
    return names.find((name) => !colors.some((each) => each.name === name)) ?? "";
  };
  if (!front && colors.length === 0) return null;
  return (
    <>
      {colors.length === 0 ? (
        <BlankPart title="Colors" words="Pick them from the front view" onAdd={find} />
      ) : (
        <Part title="Colors" {...(front && { add: "Pick a color from the front view", onAdd: find })}>
          <ul className="sheet-colors">
            {colors.map((color) => (
              <li key={color.name}>
                <i style={{ background: color.hex }} />
                <DraftText
                  name={`color.${id}.${color.name}`}
                  label="What this color is"
                  value={color.name}
                  onFinish={(name) => name && !colors.some((each) => each.name === name) && write("Name a color", colors.map((each) => (each === color ? { ...each, name } : each)))}
                />
                <span className="data">{color.hex.slice(1).toUpperCase()}</span>
                <IconButton label={`Take ${color.name} out`} icon={<X />} onClick={() => write("Take out a color", colors.filter((each) => each !== color))} />
              </li>
            ))}
          </ul>
        </Part>
      )}
      <Popover open={isFinding && front !== undefined} onClose={close} anchor={anchor} label="Pick a color">
        {isFinding && front && <ColorFinder asset={front} name={nextName()} onPick={(hex) => write("Pick a color", [...colors, { name: nextName(), hex }])} />}
      </Popover>
    </>
  );
}
