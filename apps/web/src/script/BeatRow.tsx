import { memo } from "react";
import { isOnScreen } from "../film";
import { useSpot } from "../shell/router";
import { useEntity, useSelect, useStore } from "../store";
import { putBack } from "../story/alternates";
import { setClick } from "../story/beats";
import { isSeveralLines, parseScript } from "../story/parse";
import { insertScript } from "../story/paste";
import { type Beat, unheardRecording } from "../story/read";
import { completeSpeaker, speakerPatch, speakersOf, typedSpeaker } from "../story/speakers";
import { Button } from "../ui";
import { BareButton } from "../ui/Button";
import { MousePointerClick, Plus } from "../ui/icons";
import { Alternates } from "./Alternates";
import { Field, useShown } from "./Field";
import { SpeakerField } from "./SpeakerField";
import { useScript, useScriptUi } from "./ui-state";
import { is } from "../ui/is";

/** One line of the script: who, what they say, and what happens first. */
export const BeatRow = memo(function BeatRow({ id, locked }: { id: string; locked: boolean }) {
  const beat = useEntity("beat", id);
  const store = useStore();
  const { projectId, ui, keys, root } = useScript();
  const isCurrent = useSpot((at) => at.beat === id);
  const showAction = useShown(id, "action", beat?.data.action);
  const showLine = useShown(id, "line", beat?.data.line);
  const isOpen = useScriptUi((each) => each.alternatesFor === id);
  const isTalk = useSelect((each) => each.get("project", projectId)?.data.type === "presentation");
  if (!beat) return null;

  const readSpeaker = (text: string): boolean => {
    if (beat.data.speaker || !text.includes(":")) return false;
    const speakers = speakersOf(store, projectId);
    const typed = typedSpeaker(text, speakers);
    // A line that already read this way was meant to.
    if (!typed || typedSpeaker(beat.data.line, speakers)) return false;
    store.change("Set speaker", (tx) => tx.patch("beat", id, { ...speakerPatch(typed.speaker), line: typed.rest }));
    return true;
  };

  /** Dictation and dropped text come without a paste. What was already several lines was meant to be. */
  const readLines = (text: string, base: string): boolean => {
    const { sceneId, line } = beat.data;
    // Somebody else changed the line under him. Saved as it is, both versions are there to choose from.
    if (store.get("beat", id)?.data.line !== base || store.heldEdit(id, "line")) return false;
    if (!root.current || !isSeveralLines(text) || isSeveralLines(line) || isOnScreen(beat.data)) return false;
    keys.change(root.current, () => insertScript(store, projectId, parseScript(text), { sceneId, beatId: id, at: 0, end: line.length }));
    return true;
  };

  return (
    <div className="beat" {...is("line", id)} data-beat={id} data-current={isCurrent ? "" : undefined} data-unspoken={showAction && !showLine ? "" : undefined} data-talk={isTalk ? "" : undefined}>
      {!locked && (
        <BareButton type="button" className="beat-more" aria-label="Add to this line" tabIndex={-1} onClick={(event) => ui.openMenu({ kind: "beat", id, anchor: event.currentTarget })}>
          <Plus />
        </BareButton>
      )}
      {showAction && <Field kind="beat" id={id} field="action" label="Action" placeholder="What happens" readOnly={locked} />}
      {(showLine || !showAction) && (
        <>
          <SpeakerField beat={beat} readOnly={locked} />
          {isOpen ? (
            <Alternates beat={beat} />
          ) : (
            <Field kind="beat" id={id} field="line" label="Line" placeholder="A line" readOnly={locked} onText={(text, base) => readLines(text, base) || readSpeaker(text)}>
              <Ghost beat={beat} />
            </Field>
          )}
        </>
      )}
      {/* Outside the line, because it is needed most when he has emptied it. */}
      {!locked && <Recorded beat={beat} />}
      {isTalk && <ClickMark beat={beat} locked={locked} />}
    </div>
  );
});

/** Where a slide ends. A line without one runs on into the next. */
function ClickMark({ beat, locked }: { beat: Beat; locked: boolean }) {
  const store = useStore();
  const waits = beat.data.advance.type === "cue";
  const label = waits ? "Waits for your click" : "Goes on by itself";
  return (
    <BareButton type="button" className="beat-click" role="switch" aria-checked={waits} aria-label={label} data-tip={label} tabIndex={-1} disabled={locked} onClick={() => setClick(store, beat.id, !waits)}>
      <MousePointerClick />
    </BareButton>
  );
}

/** A performance he paid for goes quiet when its words change. It waits here with the words it says. */
function Recorded({ beat }: { beat: Beat }) {
  const store = useStore();
  const recording = useSelect((each) => unheardRecording(each, beat));
  if (!recording) return null;
  return (
    <p className="beat-recorded">
      Recorded as “{recording.line}” <Button look="quiet" onClick={() => putBack(store, beat.id, recording)}>Put it back</Button>
    </p>
  );
}

/** The rest of a name he has started, in the place where it would go. Tab takes it. */
function Ghost({ beat }: { beat: Beat }) {
  const store = useStore();
  const { projectId } = useScript();
  const { line, speaker } = beat.data;
  const match = speaker || !line ? null : completeSpeaker(line, speakersOf(store, projectId));
  if (!match) return null;
  const rest = match.name.slice(line.trimStart().length);
  return (
    <span className="ghost" aria-hidden="true">
      <span>{line}</span>
      {line === line.toLowerCase() ? rest.toLowerCase() : rest}:
    </span>
  );
}
