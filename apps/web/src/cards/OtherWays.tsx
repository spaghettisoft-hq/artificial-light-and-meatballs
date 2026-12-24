import { type MouseEvent, useState } from "react";
import { useSelect, useStore } from "../store";
import type { Scene } from "../story/read";
import { Button } from "../ui";
import { BareButton } from "../ui/Button";
import { ArrowLeftRight } from "../ui/icons";
import { KeyHint } from "../ui/KeyHint";
import { addSceneAfter, scenesAfter, type Way, whose } from "./ways";

/** "2 other ways", for a mark that names them. */
export const countOf = (ways: readonly Way[]): string => (ways.length === 1 ? "1 other way" : `${ways.length} other ways`);

/** One he pressed with the mouse keeps no focus, or the next Return would press it again. His caret leaves the text he was in. */
const letGo = ({ detail, currentTarget }: MouseEvent<HTMLButtonElement>) => detail > 0 && currentTarget.blur();

type WaysProps = { ways: readonly Way[]; /** Whose way came up just now. */ now: string | undefined; isWaiting: boolean; onTake: (id?: string) => void };

/** The other ways a scene could go. A press puts the next one up. With a mouse over it, he sees them first. */
export function Ways({ ways, now, isWaiting, onTake }: WaysProps) {
  const [isOpen, setOpen] = useState(false);
  const take = (id?: string) => {
    setOpen(false);
    onTake(id);
  };
  return (
    <div className="card-ways" onPointerEnter={(event) => event.pointerType === "mouse" && setOpen(true)} onPointerLeave={() => setOpen(false)}>
      <BareButton type="button" disabled={isWaiting} aria-label={now ? `${whose(now)}. ${countOf(ways)}` : countOf(ways)} data-now={now ? "" : undefined} onClick={(event) => {
        letGo(event);
        take();
      }}>
        <ArrowLeftRight />
        <span>{now ? whose(now) : countOf(ways)}</span>
        <KeyHint keys="v" />
      </BareButton>
      {isOpen && !isWaiting && (
        <ol>
          {ways.map((way) => (
            <li key={way.id}>
              <BareButton type="button" onClick={() => take(way.id)}>
                <b>{whose(way.by)}</b>
                {way.what && way.what !== whose(way.by) && <span>{way.what}</span>}
                <Said way={way} />
              </BareButton>
            </li>
          ))}
        </ol>
      )}
    </div>
  );
}

/** What is said in it, or what happens where nobody speaks. */
function Said({ way: { lines, action } }: { way: Way }) {
  if (lines.length === 0) return <p>{action}</p>;
  return lines.map(({ id, speaker, text, action: act }) => <p key={id}>{text ? <>{speaker && <small>{speaker}</small>}{text}</> : <i>{act}</i>}</p>);
}

/** One more scene that somebody wrote for right after this one. It is only a line until he takes it. */
export function NextScene({ scene, onAdd }: { scene: Scene; onAdd: (sceneId: string) => void }) {
  const store = useStore();
  const ways = useSelect((each) => scenesAfter(each, scene), (a, b) => a.length === b.length && a.every((way, index) => way === b[index]));
  const [open, setOpen] = useState<string>();
  return ways.map((way) => (
    <div className="card-after" key={way.id} onPointerEnter={(event) => event.pointerType === "mouse" && setOpen(way.id)} onPointerLeave={(event) => event.pointerType === "mouse" && setOpen(undefined)}>
      <BareButton type="button" aria-expanded={open === way.id} onClick={(event) => {
        letGo(event);
        setOpen(open === way.id ? undefined : way.id);
      }}>Could come after this: {way.what || whose(way.by)}</BareButton>
      <Button look="quiet" onClick={() => {
        const id = addSceneAfter(store, scene, way);
        if (id) onAdd(id);
      }}>Add it</Button>
      {open === way.id && <div><Said way={way} /></div>}
    </div>
  ));
}
