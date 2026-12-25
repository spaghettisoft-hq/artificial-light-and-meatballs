import { useEffect, useRef, useSyncExternalStore } from "react";
import { useCardNote } from "../cards/keep";
import { sentencesOf } from "../cards/note";
import { PictureRow } from "../cards/PictureRow";
import "../crew/doing.css";
import { isGoing, type Work } from "../crew/jobs";
import { isShowing, Reply } from "../genui/Card";
import { posterOf } from "../media";
import { canTalk, leaveWordsOut, TalkButton, TalkNote, talkingPrompt, type Talking } from "../memo";
import type { Offer, SpliceyAnswer } from "../protocol/splicey";
import { useSelect, useStore } from "../store";
import { isTouch } from "../shell/touch";
import { Button, IconButton, InlineText } from "../ui";
import { BareButton } from "../ui/Button";
import { Image, PencilLine, X } from "../ui/icons";
import { isTyping } from "../ui/keys";
import { type Caller, SPLICEY, type Standing, type Turn } from "./caller";

type BubbleProps = { caller: Caller; now: Standing; talking: Talking; work: Work | undefined; answer: SpliceyAnswer | undefined };

/** What he says, and what the director says to him. */
export function Bubble({ caller, now, talking, work, answer }: BubbleProps) {
  const { turn, word, lost, isPen, isSending } = now;
  const note = caller.note(useCardNote(SPLICEY));
  const sentences = sentencesOf(note);
  const pictures = note.pictures ?? [];
  const files = useRef<HTMLInputElement>(null);
  const send = () => caller.send();
  useCaret(now.staysUp && !turn && !isPen, caller);
  const isNew = sentences.length > 0 || pictures.length > 0 || talking.phase !== "off" || talking.waiting > 0;
  return (
    <div className="splicey-bubble" data-own-undo="">
      {turn && !isNew && <p className="splicey-asked">{turn.said}</p>}
      {isNew && sentences.length > 0 && (
        <ol className="splicey-heard" aria-label="What you said">
          {sentences.map(({ text, marks }, index) => (
            <li key={`${index}${text}`}>
              {marks.length > 0 && <b>{marks.join(" ")}</b>}
              {text}
            </li>
          ))}
        </ol>
      )}
      <PictureRow all={pictures} onTakeOff={caller.takeOff} />
      <div className="splicey-says" role="status">
        {(lost ?? word) ? <p>{lost ?? word}</p> : isSending && pictures.some(({ assetId }) => !assetId) && <p>One moment, your picture is on its way</p>}
        {turn && !isNew && !word && (
          <>
            {(!work || isGoing(work)) && <Saying turn={turn} work={work} />}
            {answer && <Reply text={answer.reply} />}
            {work?.status === "failed" && <p>{work.error ?? "That didn’t work. Say it again?"}</p>}
            {work?.status === "cancelled" && <p>I stopped. What I did until then stays.</p>}
          </>
        )}
      </div>
      {!isNew && <Offers all={answer?.offers.slice(0, 3) ?? []} onChoose={(label) => caller.choose(label)} />}
      {answer && answer.changeIds.length + (turn?.changeIds.length ?? 0) > 0 && !isNew && (
        <p className="splicey-undo">{turn?.isTakenBack ? "Taken back" : <Button onClick={() => void caller.undo()}>Undo</Button>}</p>
      )}
      {turn && !isNew && work && isGoing(work) && work.status !== "waiting" && <p className="splicey-undo"><Button look="quiet" onClick={() => void caller.stop()}>Stop</Button></p>}
      <form
        className="splicey-ask"
        onSubmit={(event) => {
          event.preventDefault();
          send();
        }}
      >
        {canTalk() && <TalkButton talking={talking} isSending={isSending} onTalk={() => caller.listen(true)} onStay={() => undefined} onHush={() => send()} />}
        <InlineText ref={caller.bindField} label="Tell Splicey" placeholder={talkingPrompt(talking) ?? "Or type it"} value={now.typed} revision={now.sent} onChange={(text) => caller.type(text)} onSubmit={send} />
        <IconButton label="Give him a picture" icon={<Image />} onClick={() => files.current?.click()} />
        <input
          ref={files}
          type="file"
          accept="image/*"
          multiple
          hidden
          onChange={({ target }) => {
            caller.give([...(target.files ?? [])]);
            // Or the same one again would be no change.
            target.value = "";
          }}
        />
        <IconButton label={isPen ? "Put the pen down" : "Draw on the screen"} icon={<PencilLine />} pressed={isPen} onClick={() => caller.pen()} />
        <IconButton label="Send him home" keys="escape" icon={<X />} onClick={() => caller.leave()} />
      </form>
      <TalkNote talking={talking} sends onLeaveOut={() => leaveWordsOut(SPLICEY)} />
    </div>
  );
}

/** His answer as he says it. Until the first word it says what he is at. */
function Saying({ turn, work }: { turn: Turn; work: Work | undefined }) {
  const store = useStore();
  const { reply = "", doing } = useSyncExternalStore(store.said.subscribe, () => store.said.in(turn.jobId)) ?? {};
  const waits = work?.status === "waiting" ? "Waiting for the studio" : (doing ?? work?.progress?.message ?? "Let me look");
  const isSeen = isShowing(reply);
  return (
    <>
      {isSeen && <Reply text={reply} isOver={false} />}
      {(!isSeen || doing) && <p className="splicey-doing">{waits}<span className="caret" aria-hidden="true" /></p>}
    </>
  );
}

/** What he types is for him right away when he stays, unless the director is writing something else. Afterwards the caret is back where it was. */
function useCaret(isWanted: boolean, caller: Caller): void {
  const before = useRef<HTMLElement>(null);
  useEffect(() => {
    if (!isWanted || isTouch() || isTyping(document.activeElement)) return;
    if (document.activeElement instanceof HTMLElement && document.activeElement !== document.body) before.current = document.activeElement;
    caller.focus();
  }, [isWanted, caller]);
  useEffect(() => () => before.current?.focus({ preventScroll: true }), []);
}

function Offers({ all, onChoose }: { all: readonly Offer[]; onChoose: (label: string) => void }) {
  const pictures = useSelect((store) => all.map(({ assetId }) => {
    const asset = store.get("asset", assetId);
    return (asset && posterOf(asset.data)) ?? "";
  }));
  if (all.length === 0) return null;
  return (
    <ul className="splicey-offers" data-pictures={pictures.some(Boolean) ? "" : undefined}>
      {all.map(({ label }, index) => (
        <li key={label}>
          <BareButton type="button" onClick={() => onChoose(label)}>
            {pictures[index] && <img src={pictures[index]} alt="" draggable={false} />}
            {label}
          </BareButton>
        </li>
      ))}
    </ul>
  );
}
