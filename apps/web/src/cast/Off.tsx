import { useRef, useState } from "react";
import { Ink } from "../cards/Ink";
import { clock, type Mark, type Wish, wishOf } from "../cards/note";
import { shapeOf, stillOf } from "../media";
import { canTalk, isAllSaid, leaveWordsOut, TalkButton, TalkNote, talkingPrompt, useTalk } from "../memo";
import { type EntityOf, newId } from "../protocol";
import { useKept } from "../shell/kept";
import { isTouch } from "../shell/touch";
import { useSpliceyOn } from "../splicey/switch";
import { Button, InlineText } from "../ui";

type OffProps = {
  asset: EntityOf<"asset">;
  /** Names the picture for somebody who doesn't see it. */
  name: string;
  /** He wants it another way. Runs once with what he said and drew. */
  onAgain: (wish: Wish) => void;
};

/** One picture, large, where he says or draws what is off about it. It is drawn again from that, and this one stays. */
export function Off({ asset: { id, data }, name, onAgain }: OffProps) {
  const [text, setText] = useKept(`off.${id}`);
  const [marks, setMarks] = useState<readonly Mark[]>([]);
  const field = useRef<HTMLTextAreaElement>(null);
  const box = `off:${id}`;
  // "Go with number two" is for Splicey. What he has begun here goes on here.
  const isOnCall = useSpliceyOn();
  const isBegun = text.trim() !== "" || marks.length > 0;
  const { talking, ...talk } = useTalk({ box, field, save: (all) => { setText(all); return true; }, isMain: !isOnCall || isBegun });
  const since = useRef(clock());
  const draw = (mark: Mark) => setMarks((all) => [...all.filter((one) => one.id !== mark.id), mark]);
  const isReady = isBegun && isAllSaid(talking);
  const send = () => {
    if (!isReady) return;
    const said = text.trim();
    onAgain(wishOf({ heard: said ? [{ id: newId(), text: said, from: since.current, to: clock() }] : [], marks: [...marks] }));
    setText("");
    talk.forget();
  };
  const ratio = shapeOf(data);
  return (
    <div className="sheet-off">
      <div className="sheet-off-picture" style={{ "--ratio": ratio }}>
        <img src={stillOf(data) ?? ""} alt={name} draggable={false} />
        <Ink marks={marks} ratio={ratio} onDraw={draw} />
      </div>
      <div className="sheet-off-words">
        {canTalk() && <TalkButton talking={talking} onTalk={talk.start} onStay={talk.stay} onHush={talk.stop} />}
        <InlineText
          ref={field}
          label={`What is off about ${name}`}
          placeholder={talkingPrompt(talking) ?? (isTouch() ? "Say what’s off, or draw on it" : "Say what’s off, or draw on the picture")}
          value={text}
          onChange={(next, before) => {
            talk.follow(before, next);
            setText(next);
          }}
          onSubmit={send}
        />
        {isReady && <Button look="primary" onClick={send}>Draw it again</Button>}
      </div>
      {(talking.phase !== "off" || talking.waiting > 0 || talking.why || talking.isMissing) && <TalkNote talking={talking} onLeaveOut={() => leaveWordsOut(box)} />}
    </div>
  );
}
