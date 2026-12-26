import { useEffect } from "react";
import { BareButton } from "../../ui/Button";
import { useNow } from "./use-now";
import { useReveal } from "../../writers/reveal";
import { vendorName } from "../../protocol/providers";
import { type Hold, type Line, type Seat, wordsIn } from "./model";
import { doesNow, editorDoes } from "./news";
import { lettersIn, shownOf } from "./rows";

const NEWEST = 3;

export const clock = (ms: number): string => `${Math.floor(ms / 60_000)}:${String(Math.floor(ms / 1000) % 60).padStart(2, "0")}`;

type SeatProps = { seat: Seat; isStopped: boolean; onType: (id: string, letters: number) => void; onRead: (id: string) => void };

/** One writer: who, how far, and the newest words large enough to read along. */
export function SeatWords({ seat, isStopped, onType, onRead }: SeatProps) {
  const { id, vendor, state, why, lines, since, took } = seat;
  const isWriting = state === "writing" && !isStopped;
  const letters = useReveal(lettersIn(lines), isWriting);
  useEffect(() => onType(id, letters), [onType, id, letters]);
  const isBusy = (isWriting || state === "reading") && !isStopped;
  const now = useNow(isBusy && since !== undefined);
  const time = took ?? (isBusy && since !== undefined ? now - since : undefined);
  const count = shownOf(lines, letters).length;
  const name = vendorName(vendor);
  const far = [doesNow(seat, isStopped), count > 0 && state !== "failed" && `${count} ${count === 1 ? "line" : "lines"}`].filter(Boolean).join(", ");
  return (
    <section className="hold-seat" data-state={state}>
      <h2>
        {lines.length > 0 ? (
          <BareButton type="button" aria-label={`Read all of what ${name} wrote`} onClick={() => onRead(id)}>
            {name}
          </BareButton>
        ) : (
          name
        )}
      </h2>
      <p className="hold-far">
        {far}
        {time !== undefined && time > 0 && <time className="data">{clock(time)}</time>}
      </p>
      {state === "failed" ? <p className="hold-why">{why}</p> : <Newest lines={shownOf(lines, letters).slice(-NEWEST)} isWriting={isWriting} />}
    </section>
  );
}

function Newest({ lines, isWriting }: { lines: readonly { line: Line; words: string }[]; isWriting: boolean }) {
  return (
    <div className="hold-says">
      {lines.map(({ line, words }, index) => {
        const isNow = index === lines.length - 1;
        return (
          <p key={line.id} data-now={isNow && isWriting ? "" : undefined} data-quiet={line.text ? undefined : ""}>
            {line.speaker && line.text && <small>{line.speaker}</small>}
            {isNow && isWriting ? <Typed words={words} /> : words}
          </p>
        );
      })}
    </div>
  );
}

/** The caret stays with the word it is in. */
function Typed({ words }: { words: string }) {
  const at = words.trimEnd().lastIndexOf(" ") + 1;
  return (
    <>
      {words.slice(0, at)}
      <span className="hold-last">
        {words.slice(at)}
        <span className="caret" aria-hidden="true" />
      </span>
    </>
  );
}

/** The editor at the one version, beside the column that it is so far. */
export function VersionWords({ hold: { editor, seats, state } }: { hold: Hold }) {
  const { version, since } = editor ?? {};
  const isLive = state === "going" || state === "waiting";
  const now = useNow(isLive && since !== undefined);
  const time = isLive && since !== undefined ? now - since : 0;
  const last = version?.lines.at(-1);
  // What the cutter decided last.
  const sure = version?.scenes.filter(({ again }) => !again).length ?? 0;
  const scene = version?.scenes[sure - 1] ?? version?.scenes.at(-1);
  const part = version?.parts.find(({ id }) => id === last?.part);
  const from = last?.from === "owner" ? "your own words" : seats.find(({ id }) => id === last?.from)?.vendor;
  const whose = from && (from === "your own words" ? from : `from ${vendorName(from)}`);
  return (
    <div className="hold-version">
      <section className="hold-seat">
        <h2>The editor</h2>
        <p className="hold-far">
          <span>{editor && editorDoes(editor, seats, !isLive)}</span>
          {time > 0 && <time className="data">{clock(time)}</time>}
        </p>
      </section>
      {scene && (
        <p className="hold-scene" key={scene.lines.join()}>
          <span className="data">{(version?.scenes.indexOf(scene) ?? 0) + 1}</span>
          <strong>{scene.title}</strong>
          <span className="hold-camera">{scene.camera}</span>
        </p>
      )}
      {last && !version?.isDone && (
        <p className="hold-picked" data-now="">
          <small>{[part?.name, whose].filter(Boolean).join(", ")}</small>
          <span className="hold-words">{wordsIn(last)}</span>
        </p>
      )}
    </div>
  );
}
