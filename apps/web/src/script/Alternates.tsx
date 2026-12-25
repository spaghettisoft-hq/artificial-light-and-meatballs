import { useCallback, useEffect, useRef, useState } from "react";
import { MoreLines } from "../crew/MoreLines";
import { useStore } from "../store";
import { dropAlternate, sayInstead, waysToSay } from "../story/alternates";
import type { Beat } from "../story/read";
import { BareButton } from "../ui/Button";
import { X } from "../ui/icons";
import { type Draft, putAway, saveDraft } from "./drafts";
import { focusCaret, regionOf } from "./fields";
import { useScript } from "./ui-state";

/**
 * Other ways to say a line. The arrows try each one in the script itself, and so does typing a new
 * one. Return takes it. Whatever is not picked stays, with a reason if he gives one.
 */
export function Alternates({ beat }: { beat: Beat }) {
  const store = useStore();
  const { ui } = useScript();
  const { ways, picked } = waysToSay(beat.data);
  const [at, setAt] = useState(picked);
  const [idea, setText] = useState("");
  const box = useRef<HTMLDivElement>(null);
  const entry = useRef<HTMLInputElement>(null);
  /** What he is typing in here and has not finished, an idea or a reason. A field that is taken away gets no blur. */
  const unfinished = useRef<Draft | null>(null);
  const type = (draft: Omit<Draft, "beatId">) => {
    unfinished.current = { beatId: beat.id, ...draft };
    saveDraft(unfinished.current);
  };
  const finish = useCallback(() => {
    if (unfinished.current) putAway(store, unfinished.current);
    unfinished.current = null;
  }, [store]);
  const trying = idea.trim() || ways[at]?.text || beat.data.line;

  useEffect(() => {
    // Braces, because this answers with a promise in new browsers and an effect may not.
    box.current?.scrollIntoView({ block: "nearest" });
  }, []);

  useEffect(() => {
    // Somebody may delete the line while he is writing another way to say it.
    const release = store.pin(beat.id);
    return () => {
      // The line can also move to another scene, which closes this without him leaving it.
      finish();
      release();
    };
  }, [store, beat.id, finish]);

  const close = () => {
    finish();
    const root = box.current && regionOf(box.current);
    ui.openAlternates(null);
    // The line comes back on the next render.
    requestAnimationFrame(() => root && focusCaret(root, { id: beat.id, field: "line", at: store.get("beat", beat.id)?.data.line.length ?? 0 }));
  };
  const take = (text: string) => {
    sayInstead(store, beat.id, text);
    close();
  };

  const onKeyDown = (event: React.KeyboardEvent) => {
    // These keys choose between candidates while an input method is open.
    if (event.nativeEvent.isComposing) return;
    const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
    if (step !== 0 && ways.length > 0) {
      event.preventDefault();
      // What he typed joins the list, so looking at another line cannot lose it.
      finish();
      setText("");
      setAt((at + step + ways.length) % ways.length);
    } else if (event.key === "Enter") {
      event.preventDefault();
      take(trying);
    } else if (event.key === "Escape") {
      event.preventDefault();
      close();
    }
  };

  return (
    <div
      className="field field-line ways"
      ref={box}
      // Safari gives a pressed button no focus, so the list would think he had left and close first.
      onMouseDown={(event) => event.target instanceof Element && event.target.closest("button") && event.preventDefault()}
      onBlur={(event) => {
        // Leaving keeps the line as it was.
        if (event.currentTarget.contains(event.relatedTarget) || !document.hasFocus()) return;
        ui.openAlternates(null);
      }}
    >
      <p className="ways-line" aria-live="polite" data-trying={trying === beat.data.line ? undefined : ""}>
        {trying}
      </p>
      {/* The line in the script is the one above, so it is not in the list a second time. */}
      <ol onPointerLeave={(event) => event.pointerType === "mouse" && !idea && setAt(picked)}>
        {ways.map((way, index) => {
          if (index === picked) return null;
          return (
            <li key={way.id} data-on={!idea && index === at ? "" : undefined}>
              {/* Safari takes the focus away from the entry on a press, which would close the list. */}
              <BareButton type="button" tabIndex={-1} onMouseDown={keepFocus} onPointerEnter={(event) => event.pointerType === "mouse" && !idea && setAt(index)} onClick={() => take(way.text)}>
                {way.text}
                {way.author.type === "agent" && <small>{way.author.name}</small>}
              </BareButton>
              <input
                className="ways-why"
                defaultValue={way.why ?? ""}
                aria-label={`Why not “${way.text}”`}
                placeholder="Why not?"
                onChange={(event) => type({ reasonFor: way.id, text: event.target.value })}
                onBlur={finish}
                onKeyDown={(event) => {
                  if (event.key !== "Enter" && event.key !== "Escape") return;
                  event.preventDefault();
                  entry.current?.focus();
                }}
                data-own-undo=""
              />
              <BareButton type="button" className="ways-drop" onMouseDown={keepFocus} aria-label={`Delete “${way.text}”`} onClick={() => dropAlternate(store, beat.id, way.id)}>
                <X />
              </BareButton>
            </li>
          );
        })}
      </ol>
      <input
        ref={entry}
        className="ways-idea"
        autoFocus
        aria-label="Another way to say it"
        placeholder="Another way to say it"
        value={idea}
        onChange={(event) => {
          setText(event.target.value);
          type({ text: event.target.value });
        }}
        onKeyDown={onKeyDown}
        onBlur={() => {
          // Half typed or not, an idea joins the list when he goes on to something else.
          finish();
          setText("");
        }}
        data-own-undo=""
      />
      <MoreLines projectId={beat.projectId ?? ""} beatId={beat.id} />
    </div>
  );
}

const keepFocus = (event: React.MouseEvent) => event.preventDefault();
