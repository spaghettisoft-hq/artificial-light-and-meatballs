import { useEffect, useRef, useState } from "react";
import { bringWordsBack, keepWords } from "../../idea/said";
import { askForMicrophone, canTalk, leaveWordsOut, MicrophoneError, type NoMicrophone, SILENT, TalkButton, TalkNote, useTalk } from "../../memo";
import type { EntityOf } from "../../protocol";
import { EditableText } from "../../shell/EditableText";
import { isTouch } from "../../shell/touch";
import { useSelect, useStore } from "../../store";
import { beatsOf, scenesOf } from "../../story/read";
import { moveScene } from "../../story/scenes";
import { Button, IconButton, KeyHint } from "../../ui";
import { ArrowDown, ArrowUp } from "../../ui/icons";
import { Next } from "../Next";

type IterateProps = { projectId: string; onNext: () => void; onFinish: () => void };

/** The rough cut, to play and to change as often as they like. */
export function Iterate({ projectId, onNext, onFinish }: IterateProps) {
  const store = useStore();
  const scenes = useSelect((each) => scenesOf(each, projectId));
  const [hasEar, setEar] = useState(false);
  return (
    <>
      <h1>This is your rough cut.</h1>
      <p>
        {isTouch() ? "Tap the picture to play it." : <><KeyHint keys="space" /> plays it.</>} Change any line, and it’s in the film at once.
      </p>
      <ol className="welcome-scenes">
        {scenes.map((scene, index) => (
          <li key={scene.id}>
            <span className="data">{index + 1}</span>
            <Lines scene={scene} hasEar={hasEar} />
            {scenes.length > 1 && (
              <span className="welcome-order">
                <IconButton label={`Move scene ${index + 1} up`} icon={<ArrowUp />} disabled={index === 0} onClick={() => moveScene(store, scene.id, index - 1)} />
                <IconButton label={`Move scene ${index + 1} down`} icon={<ArrowDown />} disabled={index === scenes.length - 1} onClick={() => moveScene(store, scene.id, index + 1)} />
              </span>
            )}
          </li>
        ))}
      </ol>
      <Microphone isOn={hasEar} onAllowed={() => setEar(true)} />
      <div className="welcome-ways">
        <Next onPress={onNext}>Continue</Next>
        <Button look="quiet" onClick={onFinish}>
          Finish setup
        </Button>
      </div>
    </>
  );
}

function Lines({ scene, hasEar }: { scene: EntityOf<"scene">; hasEar: boolean }) {
  const beats = useSelect((store) => beatsOf(store, scene));
  return (
    <div>
      {beats.map(({ id }) => (
        <Line key={id} beatId={id} hasEar={hasEar} />
      ))}
    </div>
  );
}

const SAID = "alm.line-said.";

function Line({ beatId, hasEar }: { beatId: string; hasEar: boolean }) {
  const store = useStore();
  // Words said before a crash come back, whether or not the microphone is on again.
  useEffect(() => {
    bringWordsBack(store, SAID + beatId, store.get("beat", beatId)?.data.line ?? "", (line) => store.change("Say a line", (tx) => tx.patch("beat", beatId, { line })));
  }, [store, beatId]);
  return hasEar ? <SpokenLine beatId={beatId} /> : <EditableText kind="beat" id={beatId} field="line" label="Line" className="welcome-line" />;
}

/** A line that can be said as well. */
function SpokenLine({ beatId }: { beatId: string }) {
  const store = useStore();
  const field = useRef<HTMLTextAreaElement>(null);
  const before = useRef("");
  const box = `welcome:${beatId}`;
  const { talking, ...talk } = useTalk({ box, field, group: "welcome", save: (all) => keepWords(store, SAID + beatId, before.current, all) });
  return (
    <div className="welcome-spoken">
      <EditableText
        kind="beat"
        id={beatId}
        field="line"
        label="Line"
        className="welcome-line"
        fieldRef={field}
        onText={(text, base) => {
          before.current = base;
          talk.follow(base, text);
          return false;
        }}
      />
      <TalkButton talking={talking} onTalk={talk.start} onStay={talk.stay} onHush={talk.stop} />
      <TalkNote talking={talking} onLeaveOut={() => leaveWordsOut(box)} />
    </div>
  );
}

/** Asks for the microphone before anybody needs it, so that the system's question comes with a reason. */
function Microphone({ isOn, onAllowed }: { isOn: boolean; onAllowed: () => void }) {
  const [why, setWhy] = useState<NoMicrophone>();
  const hasDictation = useSelect(({ tools }) => tools.now === null || tools.now.selection.stt !== "none");
  if (!canTalk()) return null;
  const ask = () => {
    setWhy(undefined);
    askForMicrophone().then(onAllowed, (error: unknown) => setWhy(error instanceof MicrophoneError ? error.why : "unsupported"));
  };
  if (isOn) {
    return <p className="welcome-small">{hasDictation ? "Press the microphone beside a line and say it another way." : "Your microphone works. ALM writes down what you say once you choose a dictation model, under On this computer in Settings."}</p>;
  }
  return (
    <div className="welcome-microphone">
      <Button onClick={ask}>Enable microphone</Button>
      <p className="welcome-small">Enabling your microphone won’t start a recording.</p>
      {why && <TalkNote talking={{ ...SILENT, why }} onLeaveOut={() => undefined} />}
    </div>
  );
}
