import { type Ref, useImperativeHandle, useLayoutEffect, useRef, useState } from "react";
import { canTalk, leaveWordsOut, type Talk, TalkButton, TalkNote, talkingPrompt, useTalkKeyName } from "../memo";
import { newId } from "../protocol";
import { isTouch } from "../shell/touch";
import { keepLocal, readLocal } from "../store/local";
import { Button, InlineText } from "../ui";
import { BareButton } from "../ui/Button";
import { KeyHint } from "../ui/KeyHint";
import { Check, Image } from "../ui/icons";
import { undoAnswer } from "../crew/ask";
import { useStore } from "../store";
import { boxOf } from "./cards";
import { hear } from "./keep";
import { addPictures, takeOff } from "./pictures";
import { PictureRow } from "./PictureRow";
import { type Answer, type CardNote, clock, sentencesOf, standingOf, type Wish } from "./note";

const TYPED = "alm.card.typed.";

export type SpeechField = { focus: () => void };
type SpeechProps = {
  /** What it is about: a scene, or somebody new. */
  sceneId: string;
  label?: string;
  /** For a new voice that scenes he called Ready don't have. */
  onChangeThere?: (answer: Answer) => void;
  note: CardNote;
  talk: Talk;
  /** What he asked for when this picture was made. */
  asked: Wish | undefined;
  /** Something about the scene he has to know. */
  trouble: string | undefined;
  /** He pressed Return with nothing typed. */
  onDone: () => void;
  ref: Ref<SpeechField>;
};

/** What he says about a scene, sentence by sentence, with the numbers of his marks. He can type it as well. */
export function Speech({ sceneId, label = "What should change in this scene", onChangeThere, note, talk, asked, trouble, onDone, ref }: SpeechProps) {
  const store = useStore();
  const { talking } = talk;
  const field = useRef<HTMLTextAreaElement>(null);
  const key = useTalkKeyName();
  const [typed, setTyped] = useState(() => readLocal(TYPED + sceneId) ?? "");
  /** When he began to type it, so that a mark he made meanwhile belongs to it. */
  const since = useRef<number>(undefined);
  useImperativeHandle(ref, () => ({ focus: () => field.current?.focus() }), []);
  const type = (text: string) => {
    since.current = text ? (since.current ?? clock()) : undefined;
    setTyped(text);
    keepLocal(TYPED + sceneId, text || null);
  };
  const submit = () => {
    const text = field.current?.value.trim() ?? "";
    if (!text) {
      field.current?.blur();
      onDone();
      return;
    }
    // It is with the others before the field forgets it.
    if (!hear(sceneId, { id: newId(), text, from: since.current ?? clock(), to: clock() })) return;
    type("");
    if (field.current) field.current.value = "";
  };

  const sentences = sentencesOf(note);
  const { waiting, isUnclear } = standingOf(note);
  const open = new Set(waiting.map(({ id }) => id));
  const answered = new Set(note.answers?.flatMap(({ ids, kinds }) => (kinds.length > 0 ? ids : [])));
  const told = note.answers?.findLast((each) => each.told && !each.changeIds.some((id) => store.isTakenBack(id)));
  const last = note.answers?.at(-1);
  const pictures = note.pictures ?? [];
  const isNew = sentences.length > 0 || pictures.length > 0 || typed || talking.phase !== "off" || talking.waiting > 0;
  const why = note.why ?? (isUnclear && waiting.length === 0 ? (last?.why ?? (sentences.length === 0 ? "What should change there?" : note.isBack ? "It’s back, because this wasn’t clear. What should change here?" : "That wasn’t clear to the crew. What should change here?")) : undefined);
  const shown = isNew || !asked ? sentences : asked.sentences;
  const isTalking = talking.phase !== "off" || talking.waiting > 0;
  // There is room for four lines or so, and what he said last is the one he looks for.
  const box = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (box.current) box.current.scrollTop = box.current.scrollHeight;
  }, [shown.length, pictures.length, told?.told, why, talking.draft]);
  const files = useRef<HTMLInputElement>(null);
  return (
    <div className="card-speech" data-own-undo="">
      {canTalk() && <TalkButton talking={talking} onTalk={talk.start} onStay={talk.stay} onHush={talk.stop} />}
      <BareButton type="button" className="card-add" aria-label="Add a picture" title="Add a picture to go by. You can paste one too." onClick={() => files.current?.click()}><Image /></BareButton>
      <input
        ref={files}
        type="file"
        accept="image/*"
        multiple
        hidden
        onChange={({ target }) => {
          addPictures(store, sceneId, [...(target.files ?? [])]);
          // Or the same one again would be no change.
          target.value = "";
        }}
      />
      <div className="card-said" ref={box}>
        {why ? <p className="card-why" role="status">{why}</p> : trouble ? <p className="card-why" role="status">{trouble}</p> : !isNew && asked && <h3>You asked for</h3>}
        {shown.length > 0 && (
          <ol>
            {shown.map((sentence, index) => (
              <li key={`${index}${sentence.text}`} data-mark={sentence.marks.length > 0 ? "" : undefined}>
                <b>{sentence.marks.join(" ")}</b>
                <span>{sentence.text}</span>
                {"of" in sentence && typeof sentence.of === "string" && (answered.has(sentence.of) ? <Check aria-label="Understood" /> : open.has(sentence.of) && index === shown.length - 1 && <small className="card-thinking">Still thinking</small>)}
              </li>
            ))}
          </ol>
        )}
        <PictureRow all={isNew ? pictures : (asked?.pictures ?? [])} onTakeOff={isNew ? (id) => takeOff(store, sceneId, id) : undefined} />
        <InlineText
          ref={field}
          label={label}
          placeholder={talkingPrompt(talking) ?? (shown.length > 0 ? "Say more, or type it" : pictures.length > 0 ? "Say what you want from it, or just have it made again" : isTouch() ? "Say what’s off. Draw on the picture while you talk." : "Say what’s off, and draw on the picture while you talk.")}
          value={typed}
          onChange={type}
          onSubmit={submit}
        />
        {told?.told && (
          <p className="card-told" role="status">
            {told.told}
            {told.kept && onChangeThere && <Button look="quiet" disabled={told.isChangingThere} onClick={() => onChangeThere(told)}>{told.isChangingThere ? "One moment" : "Change it there too"}</Button>}
            {told.changeIds.length > 0 && <Button look="quiet" onClick={() => void undoAnswer(store, told)}>Undo</Button>}
          </p>
        )}
        {(isTalking || talking.why || talking.isMissing) && <TalkNote talking={talking} onLeaveOut={() => leaveWordsOut(boxOf(sceneId))} />}
      </div>
      {!isNew && canTalk() && !isTouch() && !told && <span className="card-hint"><KeyHint keys={key} /> hold to talk</span>}
    </div>
  );
}
