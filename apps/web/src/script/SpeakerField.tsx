import { useRef, useState } from "react";
import { useStore } from "../store";
import type { Beat } from "../story/read";
import { namesakesOf, speakerLink, speakerPatch, speakersOf } from "../story/speakers";
import { Field } from "./Field";
import { focusCaret, regionOf } from "./fields";
import { useScript } from "./ui-state";

const SHOWN = 6;

/** Who says it. Names already in the film are offered under it, so nobody is ever spelled twice. */
export function SpeakerField({ beat, readOnly }: { beat: Beat; readOnly: boolean }) {
  const store = useStore();
  const { projectId } = useScript();
  const [open, setOpen] = useState(false);
  const [at, setAt] = useState(-1);
  const hasTyped = useRef(false);
  const typed = beat.data.speaker?.trim().toLowerCase() ?? "";

  const known = open ? speakersOf(store, projectId).filter(({ name }) => name.toLowerCase() !== typed) : [];
  // A whole name in the field means he may want somebody else, so everyone is offered.
  const starting = known.filter(({ name }) => name.toLowerCase().startsWith(typed));
  // The film has its own by this name. Somebody else who is called the same is never taken for them by typing it.
  const namesakes = open ? namesakesOf(store, beat) : [];
  const names = [...starting.slice(0, SHOWN), ...namesakes];

  // The words he is typing and who they mean are one step, so one Cmd+Z takes back both.
  const whoIs = (name: string) => ({ characterId: speakerLink(store, projectId, name.trim()).characterId });
  const link = () => speakerLink(store, projectId, store.get("beat", beat.id)?.data.speaker ?? "");
  const choose = (speaker: ReturnType<typeof speakerPatch>, field: HTMLElement) => {
    hasTyped.current = false;
    store.change("Set speaker", (tx) => tx.patch("beat", beat.id, speaker));
    const root = regionOf(field);
    if (root) focusCaret(root, { id: beat.id, field: "line", at: 0 });
  };

  const onKeyDown = (event: React.KeyboardEvent<HTMLTextAreaElement>) => {
    // These keys choose between candidates while an input method is open.
    if (event.nativeEvent.isComposing) return;
    const picked = names[at] ?? (typed && event.key === "Tab" ? starting[0] : undefined);
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step !== 0 && names.length > 0 && at + step >= -1) {
      event.preventDefault();
      setAt(Math.min(names.length - 1, at + step));
    } else if ((event.key === "Enter" || event.key === "Tab" || event.key === ":") && (picked || typed)) {
      event.preventDefault();
      // "GAIL" typed here is the same Gail as before.
      choose(picked ? speakerPatch(picked) : link(), event.currentTarget);
    }
  };

  return (
    <div
      className="speaker"
      onFocus={() => {
        setOpen(!readOnly);
        setAt(-1);
        hasTyped.current = false;
      }}
      onInput={() => {
        hasTyped.current = true;
      }}
      onBlur={() => {
        setOpen(false);
        // A name of its own for somebody in the cast, such as "Gail (off screen)", is left alone.
        if (!hasTyped.current) return;
        hasTyped.current = false;
        store.change(typed ? "Set speaker" : "Clear speaker", (tx) => tx.patch("beat", beat.id, link()));
      }}
    >
      <Field kind="beat" id={beat.id} field="speaker" label="Speaker" placeholder="Who" readOnly={readOnly} also={whoIs} onKeyDown={onKeyDown}>
        {names.length > 0 && (
          <ul className="names" role="listbox" aria-label="Speakers">
            {names.map((speaker, index) => (
              <li
                key={speaker.characterId ?? speaker.name}
                role="option"
                aria-selected={index === at}
                // The press must not take the caret out of the field first.
                onPointerDown={(event) => {
                  event.preventDefault();
                  choose(speakerPatch(speaker), event.currentTarget);
                }}
              >
                {namesakes.includes(speaker) ? `${speaker.name}, from the cast` : speaker.name}
              </li>
            ))}
          </ul>
        )}
      </Field>
    </div>
  );
}
