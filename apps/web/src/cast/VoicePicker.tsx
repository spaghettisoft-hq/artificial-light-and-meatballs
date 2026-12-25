import { useCallback, useRef, useState } from "react";
import { score } from "../shell/match";
import { Popover } from "../ui";
import { BareButton } from "../ui/Button";

type Choice = { voiceId: string; name: string; sounds?: string };
type VoicePickerProps<C extends Choice> = { label: string; asks: string; voices: readonly C[]; chosen: Choice | undefined; onPick: (voice: C) => void };

/** More than this and he looks for a name. */
const FEW = 20;

/** The name of a voice. A press shows the others. */
export function VoicePicker<C extends Choice>({ label, asks, voices, chosen, onPick }: VoicePickerProps<C>) {
  const [open, setOpen] = useState(false);
  const [query, setQuery] = useState("");
  const anchor = useRef<HTMLButtonElement>(null);
  const found = query ? voices.filter(({ name }) => score(query, name) > 0) : voices;
  const pick = (voice: C) => {
    setOpen(false);
    onPick(voice);
  };
  return (
    <>
      <BareButton ref={anchor} type="button" className="voice-name" aria-haspopup="dialog" aria-expanded={open} onClick={() => setOpen((was) => !was)}>
        {chosen ? (
          <>
            <b>{chosen.name}</b> {chosen.sounds && <span>{chosen.sounds}</span>}
          </>
        ) : (
          <span>{asks}</span>
        )}
      </BareButton>
      <Popover open={open} onClose={useCallback(() => setOpen(false), [])} anchor={anchor} label={label} className="voice-list" onKeyDown={walk}>
        {open && voices.length > FEW && (
          <input
            type="text"
            className="voice-search"
            aria-label="Find a voice"
            placeholder="Find a voice"
            spellCheck={false}
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => event.key === "Enter" && found[0] && pick(found[0])}
          />
        )}
        {open && (
          <div role="listbox" aria-label={label}>
            {found.map((each) => (
              <BareButton
                key={each.voiceId}
                type="button"
                role="option"
                aria-selected={each.voiceId === chosen?.voiceId}
                data-autofocus={each.voiceId === chosen?.voiceId ? "" : undefined}
                onClick={() => pick(each)}
              >
                <b>{each.name}</b>
                {each.sounds && <span>{each.sounds}</span>}
              </BareButton>
            ))}
          </div>
        )}
      </Popover>
    </>
  );
}

function walk(event: React.KeyboardEvent<HTMLDivElement>): void {
  const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
  if (step === 0) return;
  event.preventDefault();
  const options = [...event.currentTarget.querySelectorAll<HTMLElement>("[role=option]")];
  const at = options.findIndex((option) => option === document.activeElement);
  // From the field, down goes to the first one.
  options[at < 0 ? 0 : (at + step + options.length) % options.length]?.focus();
}
