import { useRef } from "react";
import { Button } from "../ui";
import { BareButton } from "../ui/Button";
import { likeEarly, useEarly } from "./early";
import { FirstIdeas } from "./FirstIdeas";
import { dealLetters, useReveal } from "./reveal";
import type { Line, Pitch } from "./rounds";
import { isSameLine, writerName } from "./rounds";

type PitchCardProps = {
  pitch: Pitch | undefined;
  /** Its place in the row, for the deal. */
  seat: number;
  onKeep: (lineId: string) => void;
  onWrite: () => void;
};

/** One index card. It is on the table before a word is written, and it fills in while he reads. */
export function PitchCard({ pitch, seat, onKeep, onWrite }: PitchCardProps) {
  const data = pitch?.data;
  const isWriting = !data || data.status === "writing";
  // A card he saw being written keeps typing to its end, even when the last words come all at once.
  const wasWriting = useRef(isWriting);
  const lines = data?.lines ?? [];
  const total = [data?.title, data?.premise, ...lines.flatMap(({ speaker, text, action }) => [speaker, text, action])].reduce((sum, text) => sum + (text?.length ?? 0), 0);
  const shown = useReveal(total, isWriting && wasWriting.current);
  const deal = dealLetters(shown);
  const isTyping = isWriting || shown < total;
  const early = useEarly(pitch?.id);
  const press = (line: Line) => {
    if (pitch && isWriting) likeEarly(pitch.id, line);
    else onKeep(line.id);
  };
  const caret = isTyping && data?.title ? <span className="caret" aria-hidden="true" /> : null;

  if (data?.status === "failed") {
    return (
      <article className="pitch" data-failed="" style={{ "--seat": seat }} aria-label={pitch && writerName(pitch)}>
        <p className="pitch-writer">{pitch && writerName(pitch)}</p>
        <p className="turn-failed">{data.why}</p>
      </article>
    );
  }
  const title = deal(data?.title ?? "");
  const premise = deal(data?.premise ?? "");
  return (
    <article className="pitch" style={{ "--seat": seat }} aria-busy={isTyping} aria-label={data?.title || "A pitch being written"}>
      <header>
        <p className="pitch-writer">{pitch ? writerName(pitch) : "\u00a0"}</p>
        {!isWriting && <Button onClick={onWrite}>Write it</Button>}
        <h2>{title || (isTyping && <span className="caret" aria-hidden="true" />)}</h2>
      </header>
      {data && !data.title && (
        <>
          <p className="pitch-angle">{data.why}</p>
          <FirstIdeas seat={seat} />
        </>
      )}
      {premise && (
        <p className="pitch-premise">
          {premise}
          {lines.length === 0 && caret}
        </p>
      )}
      <ol className="pitch-lines">
        {lines.map((line, index) => {
          const parts = { speaker: deal(line.speaker ?? ""), text: deal(line.text), action: deal(line.action ?? "") };
          if (!parts.speaker && !parts.text && !parts.action) return null;
          return <PitchLine key={line.id} line={line} isKept={line.kept || early.some((one) => isSameLine(one, line))} parts={parts} caret={index === lines.length - 1 ? caret : null} onKeep={() => press(line)} />;
        })}
      </ol>
      {!isTyping && data && (
        <footer>
          <p className="pitch-why">{data.why}</p>
        </footer>
      )}
    </article>
  );
}

type PitchLineProps = { line: Line; isKept: boolean; parts: { speaker: string; text: string; action: string }; caret: React.ReactNode; onKeep: () => void };

function PitchLine({ line, isKept, parts, caret, onKeep }: PitchLineProps) {
  const isScreen = /^on screen$/i.test(line.speaker ?? "");
  if (!line.text) {
    return (
      <li className="pitch-silent">
        {parts.action}
        {caret}
      </li>
    );
  }
  return (
    <li>
      <BareButton type="button" className="pitch-line" data-screen={isScreen ? "" : undefined} aria-pressed={isKept} onClick={onKeep}>
        <span className="pitch-speaker">{parts.speaker}</span>
        <span className="pitch-text">
          <span>{parts.text}</span>
          {!parts.action && caret}
        </span>
        {parts.action && (
          <span className="pitch-action">
            {parts.action}
            {caret}
          </span>
        )}
      </BareButton>
    </li>
  );
}
