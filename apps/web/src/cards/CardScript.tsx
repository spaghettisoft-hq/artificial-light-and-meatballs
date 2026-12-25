import { useLayoutEffect, useRef, useState } from "react";
import { findVoice } from "../cast/voices";
import { isOnScreen } from "../film";
import { type FilmPlayer, useFrame } from "../player";
import { compareRank } from "../protocol";
import { EditableText } from "../shell/EditableText";
import { useStore } from "../store";
import { type Beat, isLocked, type Scene, type Span } from "../story/read";
import { BareButton } from "../ui/Button";
import { CUT } from "./apply";
import { difference } from "./diff";
import { voicesOf } from "./voices";
import { is } from "../ui/is";

type CardScriptProps = {
  scene: Scene;
  beats: readonly Beat[];
  /** Lines as they were before he said anything, as in `CardNote.was`. */
  was: Readonly<Record<string, string>>;
  /** It was made that way already, so what went is no news. */
  isMade: boolean;
  spans: ReadonlyMap<string, Span>;
  /** Only while it plays, to show the line he hears. */
  player: FilmPlayer | undefined;
};

/** Who says what, on a card. What just changed is marked, and any line can be written over where it is. */
export function CardScript({ scene, beats, was, isMade, spans, player }: CardScriptProps) {
  const store = useStore();
  const voices = voicesOf(store, scene.projectId ?? "");
  const readOnly = isLocked(scene);
  const cut = isMade ? [] : Object.entries(was).filter(([key]) => key.startsWith(CUT)).map(([key, text]) => ({ order: key.slice(CUT.length), text }));
  const rows = [...beats.map((beat) => ({ order: beat.data.order, beat })), ...cut.map(({ order, text }) => ({ order, text, beat: undefined }))].sort((a, b) => compareRank(a.order, b.order));
  return (
    <div className="card-script">
      {(scene.data.action || beats.length === 0) && (
        <div className="card-seen">
          <Words kind="scene" id={scene.id} field="action" label="What we see" text={scene.data.action} was={was[`${scene.id}:action`]} isMade={isMade} readOnly={readOnly} />
        </div>
      )}
      {rows.map(({ order, beat, ...row }) => {
        if (!beat) return <p className="card-line" key={`${CUT}${order}`}><del>{"text" in row ? row.text : ""}</del></p>;
        const { id, data: { speaker = "", line, action } } = beat;
        const voice = isOnScreen(beat.data) ? undefined : voices.get(speaker.trim());
        const span = spans.get(id);
        return (
          <div className="card-line" key={id} data-beat={id} {...is("line", id)}>
            {player && span && <Playing player={player} span={span} />}
            {speaker && (
              <h3>
                {speaker}
                {voice && line.trim() && <small key={`${voice.voiceId}${voice.speed}`}>{findVoice(voice)?.name}{voice.speed < 1 ? ", slower" : voice.speed > 1 ? ", faster" : ""}</small>}
              </h3>
            )}
            {(line || was[`${id}:line`] || !action) && <Words kind="beat" id={id} field="line" label={`${speaker || "Line"} says`} text={line} was={was[`${id}:line`]} isMade={isMade} readOnly={readOnly} />}
            {(action || was[`${id}:action`]) && <div className="card-act"><Words kind="beat" id={id} field="action" label={`What ${speaker || "happens"} does`} text={action} was={was[`${id}:action`]} isMade={isMade} readOnly={readOnly} /></div>}
          </div>
        );
      })}
    </div>
  );
}

/** A mark beside the line that is heard now. */
function Playing({ player, span: { at, frames } }: { player: FilmPlayer; span: Span }) {
  const frame = useFrame(player);
  return frame >= at && frame < at + frames ? <i className="card-playing" /> : null;
}

type WordsProps = { kind: "beat" | "scene"; id: string; field: "line" | "action"; label: string; text: string; was: string | undefined; isMade: boolean; readOnly: boolean };

/** One text. After a change it shows what went and what came, and a press on it opens it for writing. */
function Words({ kind, id, field, label, text, was, isMade, readOnly }: WordsProps) {
  const [isOpen, setOpen] = useState(false);
  const box = useRef<HTMLDivElement>(null);
  const isChanged = was !== undefined && was !== text;
  useLayoutEffect(() => {
    if (isOpen) box.current?.querySelector("textarea")?.focus();
  }, [isOpen]);
  if (isChanged && !isOpen) {
    return (
      <BareButton type="button" className="card-change" disabled={readOnly} aria-label={`${label}: ${text}. It was: ${was || "nothing"}`} onClick={() => setOpen(true)}>
        {difference(was, text).filter(({ is }) => !isMade || is !== "gone").map((part, index) => {
          const key = `${index}${part.text}`;
          if (part.is === "same") return <span key={key}>{part.text}</span>;
          // The space before it is no part of what is marked.
          const words = part.text.trimStart();
          return <span key={key}>{part.text.length > words.length && " "}{part.is === "gone" ? <del>{words}</del> : <ins>{words}</ins>}</span>;
        })}
      </BareButton>
    );
  }
  return (
    <div ref={box} onBlur={() => setOpen(false)}>
      {kind === "beat" ? <EditableText kind="beat" id={id} field={field} label={label} readOnly={readOnly} /> : <EditableText kind="scene" id={id} field="action" label={label} placeholder="What we see" readOnly={readOnly} />}
    </div>
  );
}
