import { useEffect, useRef, useState } from "react";
import { bringWordsBack, keepWords } from "../../idea/said";
import { askForMicrophone, canTalk, leaveWordsOut, MicrophoneError, type NoMicrophone, SILENT, TalkButton, TalkNote, useTalk } from "../../memo";
import { isStandIn } from "../../production/stand-in";
import { suggestShots } from "../../production/shots";
import { drawingNews, drawingTrouble } from "../../production/stills";
import type { EntityOf } from "../../protocol";
import { vendorName } from "../../protocol/providers";
import { EditableText } from "../../shell/EditableText";
import { isTouch } from "../../shell/touch";
import { same, useSelect, useStore } from "../../store";
import { beatsOf, isLocked, scenesOf, shotsOf } from "../../story/read";
import { addScene, moveScene } from "../../story/scenes";
import { Button, IconButton, KeyHint } from "../../ui";
import { ArrowDown, ArrowUp } from "../../ui/icons";
import { does } from "../../ui/is";
import { drawIt } from "../draw-it";
import { Next } from "../Next";
import { chooseDrawer, drawerIn } from "../writing";

type IterateProps = { projectId: string; onNext: () => void; onFinish: () => void };

/** The rough cut, to play and to change as often as they like. */
export function Iterate({ projectId, onNext, onFinish }: IterateProps) {
  const store = useStore();
  const scenes = useSelect((each) => scenesOf(each, projectId));
  const [hasEar, setEar] = useState(false);
  const shoot = () => {
    const [first] = scenes;
    // What is filmed is a shot, and the next step has its prompt.
    if (first && shotsOf(store, first).length === 0 && !isLocked(first)) suggestShots(store, [first]);
    onNext();
  };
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
            <div>
              <Lines scene={scene} hasEar={hasEar} />
              <Picture scene={scene} />
            </div>
            {scenes.length > 1 && (
              <span className="welcome-order">
                <IconButton label={`Move scene ${index + 1} up`} icon={<ArrowUp />} disabled={index === 0} onClick={() => moveScene(store, scene.id, index - 1)} />
                <IconButton label={`Move scene ${index + 1} down`} icon={<ArrowDown />} disabled={index === scenes.length - 1} onClick={() => moveScene(store, scene.id, index + 1)} />
              </span>
            )}
          </li>
        ))}
      </ol>
      <div className="welcome-ways">
        <Button look="quiet" onClick={() => addScene(store, projectId, scenes.length)}>
          Add a scene
        </Button>
      </div>
      <Microphone isOn={hasEar} onAllowed={() => setEar(true)} />
      <div className="welcome-ways">
        <Next onPress={shoot} isOff={scenes.length === 0}>This is the shot</Next>
        <Button look="quiet" onClick={onFinish}>
          Finish setup
        </Button>
      </div>
      <p className="welcome-small">In the studio: 3D Previs and pre-shoot checks in Rough Cut; local GPU Post-FX and beat-sync in Edit ($0).</p>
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

/** A scene whose picture is only lent says so, and gets one of its own when somebody can draw it. Nothing waits for that. */
function Picture({ scene }: { scene: EntityOf<"scene"> }) {
  const store = useStore();
  const isLent = useSelect((each) => isStandIn(each, scene));
  const news = useSelect((each) => drawingNews(each, scene), same);
  const trouble = useSelect((each) => drawingTrouble(each, scene));
  const drawer = useSelect(drawerIn);
  if (!isLent) return news?.type === "drawing" ? <p className="welcome-small" role="status">{news.words}</p> : null;
  return (
    <div className="welcome-lent">
      <p className="welcome-small">
        <b>Stand-in</b> · {news?.type === "drawing" ? news.words : "a closer look at your first picture"}
      </p>
      {drawer && news?.type !== "drawing" && (
        <Button look="quiet" onClick={() => void chooseDrawer(store, drawer).then((isChosen) => isChosen && drawIt(store, scene))} {...does(`Sends the words of this scene to ${vendorName(drawer)}, who draws it`, { isFinal: true })}>
          Draw it with {vendorName(drawer)}
        </Button>
      )}
      {trouble && news?.type !== "drawing" && <p className="welcome-problem">{trouble}</p>}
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
