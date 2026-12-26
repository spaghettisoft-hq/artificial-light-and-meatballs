import { useRef, useState } from "react";
import { Button, IconButton, MenuList } from "../../ui";
import { BareButton } from "../../ui/Button";
import { Plus } from "../../ui/icons";
import { type Cut, lengthOf } from "../edit/shots";
import { familyOf, isSameKind, isShort, labelOf, PLATFORMS, shapeOf, sourceFor, type Variant } from "./names";
import { is } from "../../ui/is";

/** The lengths and shapes a commercial goes out in. */
const VARIANTS: readonly { id: string; title: string; variant: Variant }[] = [
  { id: "make-tall", title: "Make a 9:16", variant: { shape: "9:16" } },
  { id: "make-square", title: "Make a 1:1", variant: { shape: "1:1" } },
  { id: "make-wide", title: "Make a 16:9", variant: { shape: "16:9" } },
  { id: "make-60", title: "Make a 60", variant: { seconds: 60 } },
  { id: "make-30", title: "Make a 30", variant: { seconds: 30 } },
  { id: "make-15", title: "Make a 15", variant: { seconds: 15 } },
];

/** What can still be made of this film: nothing it has already, and nothing longer than it is. */
export const variantsFor = (cut: Cut, cuts: readonly Cut[]): typeof VARIANTS =>
  VARIANTS.filter(({ variant }) => {
    const source = sourceFor(cut, variant, cuts);
    return source !== undefined && !("seconds" in variant && lengthOf(source.data) <= variant.seconds * source.data.format.fps);
  });

type VersionsProps = { cut: Cut; cuts: readonly Cut[]; onCut: (id: string) => void; onMake: ((variant: Variant) => void) | undefined };

/** The film's other lengths and shapes, by where they are watched. There is only a button until he makes one. Its Shorts have a list of their own. */
export function Versions({ cut, cuts, onCut, onMake }: VersionsProps) {
  const [open, setOpen] = useState(false);
  const button = useRef<HTMLButtonElement>(null);
  const family = familyOf(cut, cuts).filter((each) => !isShort(each));
  const [film = cut] = family;
  const variants = onMake ? variantsFor(cut, cuts) : [];
  // From a Short, this is the way back to the film.
  const isAlone = family.length < 2 && !isShort(cut);
  const opens = { ref: button, "aria-haspopup": "menu" as const, "aria-expanded": open, onClick: () => setOpen((was) => !was) };
  if (isAlone && variants.length === 0) return null;
  return (
    <div className="cut-versions" data-alone={isAlone ? "" : undefined}>
      {!isAlone && (
        <ul aria-label="Versions of this film">
          {family.map((each) => (
            <li key={each.id} {...is("cut", each.id)}>
              <BareButton type="button" aria-pressed={isSameKind(each, cut, cuts)} data-tip={each.data.name} onClick={() => onCut(each.id)}>
                <Label cut={each} film={film} />
              </BareButton>
            </li>
          ))}
        </ul>
      )}
      {variants.length > 0 &&
        (isAlone ? (
          <Button look="quiet" icon={<Plus />} {...opens}>
            Another shape or length
          </Button>
        ) : (
          <IconButton label="Another shape or length" icon={<Plus />} {...opens} />
        ))}
      <MenuList open={open} onClose={() => setOpen(false)} anchor={button} label="Another shape or length" items={variants.map(({ id, title, variant }) => ({ id, label: title, ...("shape" in variant && { detail: PLATFORMS[variant.shape] }), onSelect: () => onMake?.(variant) }))} />
    </div>
  );
}

/** "YouTube 16:9" for a whole film. A shorter one says how long it is instead. */
function Label({ cut, film }: { cut: Cut; film: Cut }) {
  const label = labelOf(cut, film);
  const shape = cut.data.targetFrames === undefined ? shapeOf(cut.data.format) : undefined;
  return shape ? <><small>{PLATFORMS[shape]}</small> {label}</> : label;
}
