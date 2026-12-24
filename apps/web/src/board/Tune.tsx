import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { undoAnswer } from "../crew/ask";
import { Doing } from "../crew/Doing";
import { type Tuning, tuneScene, tuningOf } from "../crew/tune";
import { canTalk, isAllSaid, leaveWordsOut, settleWords, TalkButton, TalkNote, talkingPrompt, useTalk } from "../memo";
import { drawingTrouble } from "../production/stills";
import { same, type Store, useSelect, useStore } from "../store";
import { isLocked, type Scene } from "../story/read";
import { Button, IconButton, InlineText } from "../ui";
import { ArrowUp } from "../ui/icons";
import { going, isSeen, keepNote, markSeen, readNote } from "./drafts";

type TuneProps = { scene: Scene; name: string };

/**
 * The last line of a card. He types or says what is off about this scene, and the crew answers in the same place.
 * It waits for nobody: the next card is ready while this one is being changed.
 */
export function Tune({ scene, name }: TuneProps) {
  const locked = isLocked(scene);
  useEffect(() => {
    // He likes it as it is. A note that still waited for its last words stays one he can read.
    if (locked) going.delete(scene.id);
  }, [locked, scene.id]);
  // Without a line there is nothing to stop a recording with, so it ends with the line.
  return locked || !scene.projectId ? null : <Line scene={scene} name={name} />;
}

function Line({ scene, name }: TuneProps) {
  const store = useStore();
  const { id, projectId } = scene;
  const [text, setText] = useState(() => readNote(id));
  const [isWriting, setWriting] = useState(false);
  const field = useRef<HTMLTextAreaElement>(null);
  const tuning = useSelect((each) => tuningOf(each, projectId ?? "", id), same);
  const isTakenBack = useSelect((each) => tuning?.type === "done" && tuning.answer.changeIds.some((change) => each.isTakenBack(change)));
  const [seen, setSeen] = useState<string>();
  const isOver = tuning !== undefined && tuning.type !== "going" && (seen === tuning.work.id || isTakenBack || isSeen(id, tuning.work.id));
  useEffect(() => {
    // Taken back with Cmd+Z, it would be here again after a reload.
    if (isTakenBack && tuning) markSeen(id, tuning.work.id);
  }, [isTakenBack, tuning, id]);
  const box = `note:${id}`;
  const { talking, ...talk } = useTalk({ box, field, save: (all) => keepNote(id, all), group: `wall:${projectId}` });
  /** He pressed Return before the last words were here. He goes on, and it goes by itself, also when this card was gone in between. */
  const [isSending, setIsSending] = useState(() => going.has(id));
  const setSending = (goes: boolean) => {
    setIsSending(goes);
    if (goes) going.add(id);
    else going.delete(id);
  };
  const isAllHere = isAllSaid(talking);
  const type = (next: string) => {
    setText(next);
    keepNote(id, next);
  };
  const finish = () => {
    if (!tuning || tuning.type === "going") return;
    markSeen(id, tuning.work.id);
    setSeen(tuning.work.id);
  };
  const send = () => {
    talk.stop();
    const note = field.current?.value.trim() ?? "";
    // Back on the card, so the arrows go on to the next one.
    if (field.current === document.activeElement) field.current?.closest<HTMLElement>("[data-card]")?.focus({ preventScroll: true });
    if (!isAllHere) return setSending(true);
    if (!note || !projectId) return;
    // It is on its way, and kept until the studio has it, before the line forgets it.
    tuneScene(store, projectId, id, note);
    type("");
    if (field.current) field.current.value = "";
    talk.forget();
    settleWords(box);
  };
  const listen = () => {
    // He has more to say.
    if (isSending) setSending(false);
    talk.start();
  };
  const goOn = () => {
    setSending(false);
    // With a part missing, he should see that before it goes.
    if (!talking.isMissing) send();
  };
  const latest = useRef(goOn);
  useLayoutEffect(() => {
    latest.current = goOn;
  });
  useEffect(() => {
    if (isSending && isAllHere) latest.current();
  }, [isSending, isAllHere]);

  const isTalking = talking.phase !== "off" || talking.waiting > 0;
  const answer = isWriting || text || isTalking || isOver ? undefined : tuning;
  return (
    <form
      className="card-tune"
      data-state={answer ? answer.type : text || isTalking ? "draft" : "empty"}
      data-own-undo=""
      onFocus={({ target, currentTarget }) => {
        const isInWords = target instanceof HTMLTextAreaElement;
        setWriting(isInWords);
        // He has more to say.
        if (isInWords && isSending) setSending(false);
        // The line of a card at the bottom would be half under the strip.
        currentTarget.scrollIntoView?.({ block: "nearest" });
      }}
      onBlur={() => setWriting(false)}
      onSubmit={(event) => {
        event.preventDefault();
        send();
      }}
    >
      {answer && <Answered scene={scene} tuning={answer} onAgain={() => projectId && tuneScene(store, projectId, id, answer.asked)} onUndo={() => void undoFor(store, answer, finish)} />}
      <InlineText ref={field} label={`What should change in ${name}`} placeholder={talkingPrompt(talking) ?? "What should change?"} value={text} onChange={(next, before) => {
        finish();
        talk.follow(before, next);
        type(next);
      }} onSubmit={send} />
      <span className="tune-tools">
        {canTalk() && <TalkButton talking={talking} isSending={isSending} onTalk={listen} onStay={talk.stay} onHush={talk.stop} />}
        {text && !isSending && <IconButton label="Send it to the crew" keys="enter" icon={<ArrowUp />} type="submit" onMouseDown={(event) => event.preventDefault()} />}
      </span>
      {(isTalking || talking.why || talking.isMissing) && <TalkNote talking={talking} onLeaveOut={() => leaveWordsOut(box)} />}
    </form>
  );
}

async function undoFor(store: Store, tuning: Tuning, finish: () => void): Promise<void> {
  if (tuning.type !== "done") return;
  finish();
  await undoAnswer(store, tuning.answer);
}

type AnsweredProps = { scene: Scene; tuning: Tuning; onAgain: () => void; onUndo: () => void };

function Answered({ scene, tuning, onAgain, onUndo }: AnsweredProps) {
  const trouble = useSelect((store) => (tuning.type === "done" && tuning.answer.changeIds.length > 0 ? drawingTrouble(store, scene) : undefined));
  return (
    <div className="tune-answer" role="status">
      {tuning.type === "going" && <Doing work={tuning.work} fallback={tuning.work.status === "queued" ? "Next in line" : "Reading the scene"} />}
      {tuning.type === "done" && (
        <>
          {/* There is room for one of them, and what he can see for himself needs no words. */}
          <p className={trouble && "turn-failed"}>{trouble ?? tuning.answer.reply}</p>
          {tuning.answer.places.map(({ label, href }) => href && <a key={href} href={href}>{label}</a>)}
          {tuning.answer.changeIds.length > 0 && <Button look="quiet" onClick={onUndo}>Undo</Button>}
        </>
      )}
      {tuning.type === "failed" && (
        <>
          <p className="turn-failed">{tuning.why}</p>
          <Button look="quiet" onClick={onAgain}>Try again</Button>
        </>
      )}
    </div>
  );
}
