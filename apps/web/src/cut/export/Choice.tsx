import { useRef, useState } from "react";
import { Popover, SegmentedControl } from "../../ui";
import { BareButton } from "../../ui/Button";
import { Check, ChevronDown } from "../../ui/icons";
import { type Audience, type Choices, choose, filesFor, type Limits, offered, sentenceFor } from "./choices";

/** What it will make, in one line. A press on it changes that. */
export function Choice({ choices, limits, name, disabled = false }: { choices: Choices; limits: Limits; name: string; /** What he chose is on its way. */ disabled?: boolean }) {
  const [open, setOpen] = useState(false);
  if (disabled && open) setOpen(false);
  const button = useRef<HTMLButtonElement>(null);
  const { audience, burn } = choices;
  const made = filesFor(choices, limits);
  return (
    <>
      <BareButton ref={button} type="button" className="export-choice" disabled={disabled} aria-haspopup="dialog" aria-expanded={open} onPointerDown={(event) => open && event.preventDefault()} onClick={() => setOpen((was) => !was)}>
        {sentenceFor(choices, limits, name)}
        <ChevronDown />
      </BareButton>
      <Popover open={open} onClose={() => setOpen(false)} anchor={button} label="What to make" side="top" className="export-menu">
        <SegmentedControl<Audience>
          label="Who it is for"
          value={audience}
          options={[
            { value: "public", label: "For everyone" },
            { value: "private", label: "Private review" },
          ]}
          onChange={(next) => choose({ audience: next })}
        />
        <ul>
          {offered(audience, limits).map(({ kind, label, detail }) => {
            const isOn = made.includes(kind);
            return (
              <li key={kind}>
                <BareButton type="button" role="checkbox" aria-checked={isOn} onClick={() => choose({ files: isOn ? made.filter((each) => each !== kind) : [...made, kind] })}>
                  <Check />
                  <span>{label}</span>
                  <small>{detail}</small>
                </BareButton>
              </li>
            );
          })}
          <li className="export-burn">
            <BareButton type="button" role="checkbox" aria-checked={burn} onClick={() => choose({ burn: !burn })}>
              <Check />
              <span>Captions on the picture</span>
            </BareButton>
          </li>
        </ul>
      </Popover>
    </>
  );
}
