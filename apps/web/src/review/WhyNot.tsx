import { useEffect, useRef } from "react";
import { useKept } from "../shell/kept";
import { InlineText } from "../ui";
import { BareButton } from "../ui/Button";
import { whyName } from "./actions";

const REASONS = ["It’s on purpose", "Not true", "Not worth it"];
const PATIENCE_MS = 8000;

/** Offers a reason after a finding is gone. `onWhy` puts it on record, and forgets what was typed after that. He owes nobody one, so it leaves by itself. */
export function WhyNot({ noteId, onWhy, onDone }: { noteId: string; onWhy: (why: string) => void; onDone: () => void }) {
  const [text, setText] = useKept(whyName(noteId));
  const done = useRef(onDone);
  useEffect(() => {
    done.current = onDone;
  }, [onDone]);
  useEffect(() => {
    if (text) return undefined;
    const timer = setTimeout(() => done.current(), PATIENCE_MS);
    return () => clearTimeout(timer);
  }, [text]);
  const isSaid = useRef(false);
  const finish = (why: string) => {
    if (isSaid.current || !why.trim()) return;
    isSaid.current = true;
    onWhy(why.trim());
  };
  // He can also leave the room in the middle of it.
  const latest = useRef(() => finish(text));
  useEffect(() => {
    latest.current = () => finish(text);
  });
  useEffect(() => () => latest.current(), []);
  const say = (why: string) => {
    finish(why);
    onDone();
  };
  return (
    <div className="why-not" data-own-undo="" role="group" aria-label="Why it was dismissed">
      <p>Dismissed. A reason helps next time.</p>
      <div>
        {REASONS.map((reason) => (
          <BareButton key={reason} type="button" onClick={() => say(reason)}>
            {reason}
          </BareButton>
        ))}
        <InlineText label="Another reason" placeholder="Or say why" value={text} onChange={setText} onSubmit={() => say(text)} />
      </div>
    </div>
  );
}
