import { SAYS_YES } from "./all-good";
import { type RefObject, useEffect } from "react";
import { scenePicture } from "../projects/film-facts";
import { cardWords, firstLine } from "../story/read";
import { useSelect } from "../store";
import { Button } from "../ui";
import { BareButton } from "../ui/Button";
import { Check } from "../ui/icons";
import { keepFocus } from "./hands";
import type { Card, State } from "./stack";
import { revisionsOf, waitWords } from "./stack";
import { does, is } from "../ui/is";

const WORDS: Record<State, string> = { waiting: "waits for you", moment: "one moment", making: "being made", ready: "ready" };
/** A drawing takes about this long. The line under it slows down as it gets there. */
export const DRAWN_MS = 70_000;

type RowProps = { stack: readonly Card[]; current: string | undefined; since: (sceneId: string) => number | undefined; onPick: (sceneId: string) => void; /** Says yes to all that are done. Only there when there are any. */ onAllGood: (() => void) | undefined; ref: RefObject<HTMLDivElement | null> };

/** How many are left, and every scene in small, with what goes on with it. */
export function Row({ stack, current, since, onPick, onAllGood, ref }: RowProps) {
  const left = stack.filter(({ state }) => state !== "ready").length;
  const making = stack.filter(({ state, waitsFor }) => state === "making" && waitsFor.length === 0).length;
  const waits = waitWords(stack);
  // A long film has more of them than fit.
  useEffect(() => {
    ref.current?.querySelector("[aria-current]")?.scrollIntoView?.({ block: "nearest", inline: "center" });
  }, [ref, current]);
  return (
    <div className="cards-row" ref={ref}>
      <p role="status" data-all={left === 0 ? "" : undefined}>
        {left > 0 ? <><strong>{left}</strong> left</> : "All ready"}
        {making > 0 && <small>{making} being made</small>}
        {waits && <small>{waits}</small>}
      </p>
      <ol>
        {stack.map(({ id, state, waitsFor }, index) => (
          <li key={id}>
            <Small id={id} number={index + 1} state={state} isHeld={waitsFor.length > 0} isCurrent={id === current} since={since(id)} onPick={onPick} />
          </li>
        ))}
      </ol>
      {onAllGood && <Button look="quiet" className="cards-all-good" onPointerDown={keepFocus} onClick={onAllGood} {...does(SAYS_YES)}>They’re all good</Button>}
    </div>
  );
}

function Small({ id, number, state, isHeld, isCurrent, since, onPick }: { id: string; number: number; state: State; /** It waits for somebody new, and nobody is drawing. */ isHeld: boolean; isCurrent: boolean; since: number | undefined; onPick: (sceneId: string) => void }) {
  const picture = useSelect((store) => scenePicture(store, id));
  const { title, words, revision } = useSelect((store) => {
    const scene = store.get("scene", id);
    if (!scene) return { title: "", words: "", revision: 0 };
    return { title: scene.data.title, words: cardWords(store, scene) ?? (firstLine(store, scene) || scene.data.title), revision: revisionsOf(store, scene).now + 1 };
  });
  return (
    <BareButton type="button" className="cards-small" {...is("scene", id, "", isHeld ? "waits for somebody new" : WORDS[state])} {...does("Goes to its card")} data-scene={id} data-state={state} aria-current={isCurrent ? "step" : undefined} aria-label={`Scene ${number}${title ? `, ${title}` : ""}: ${isHeld ? "waits for somebody new" : WORDS[state]}${revision > 1 ? `, revision ${revision}` : ""}`} onPointerDown={(event) => event.preventDefault()} onClick={() => onPick(id)}>
      {picture ? <img src={picture} alt="" draggable={false} /> : <span>{words}</span>}
      {state === "ready" && <i><Check /></i>}
      {state === "making" && !isHeld && <u key={since} style={{ animationDuration: `${DRAWN_MS}ms`, animationDelay: `${Math.min(0, (since ?? Date.now()) - Date.now())}ms` }} />}
      {state === "moment" && <q>One moment</q>}
      {revision > 1 && <em>{revision}</em>}
    </BareButton>
  );
}
