import { type Ref, type RefObject, useImperativeHandle, useRef } from "react";
import { boxOf } from "../cards/cards";
import { Ink } from "../cards/Ink";
import { draw, hear, useCardNote } from "../cards/keep";
import { usePictures } from "../cards/pictures";
import { Speech, type SpeechField } from "../cards/Speech";
import type { Swipe } from "../cards/swipe";
import { useCards } from "../cards/use-cards";
import { castingOf } from "../cards/voices";
import { frontOf } from "../cast/making";
import { roughSample } from "../cast/samples";
import { SampleButton } from "../cast/SampleButton";
import { findVoice } from "../cast/voices";
import { speaks } from "../film";
import { shapeOf, stillOf } from "../media";
import { useTalk } from "../memo";
import { drawingOf } from "../production/drawing";
import { EditableText } from "../shell/EditableText";
import { type Store, useStore } from "../store";
import { beatsOf, scenesOf } from "../story/read";
import { BareButton } from "../ui/Button";
import { jobIdFor } from "../voices/job-id";
import type { Casting } from "./casting";
import { besides, comingFor, type Person, scenesWith, stuckFor, troubleFor, versionsOf, wishOn } from "./people";
import { is } from "../ui/is";

export type PersonActions = { hear: () => void; write: () => void; pick: (index: number) => void };
type PersonCardProps = {
  person: Person;
  casting: Casting;
  isMaking: boolean;
  /** He holds the key that shows the picture before. */
  isBefore: boolean;
  swipe: Swipe | undefined;
  onDone: () => void;
  box: RefObject<HTMLElement | null>;
  ref: Ref<PersonActions>;
};

const SWIPED = { up: "Go", side: "Later", down: "Back" } as const;
/** The front of somebody is taller than wide, also before anybody has measured it. */
const TALL = 3 / 4;
/** The shape of their pictures, width over height. */
export function shapeFor(store: Store, person: Person | undefined): number {
  const first = store.get("asset", person && versionsOf(person)[0]?.assetId)?.data;
  return first?.width ? shapeOf(first) : TALL;
}

/** Somebody the script brought, with all he needs to say yes to them: how they might look, who they are, how they sound, and which scenes wait. */
export function PersonCard({ person, casting, isMaking, isBefore, swipe, onDone, box, ref }: PersonCardProps) {
  const store = useStore();
  const { id, data } = person;
  const { projectId } = casting;
  const note = useCardNote(id);
  const versions = versionsOf(person);
  const up = useCards(() => casting.upOf(person));
  const wish = wishOn(up);
  const side = besides(versions, up);
  const scenes = useCards(() => scenesWith(store, projectId, person).filter(({ scene }) => data.stage !== "mockup" || !drawingOf(store, scene)).map(({ scene, number }) => ({ id: scene.id, number, title: scene.data.title })));
  // Of somebody he has, only what he hasn't let go of yet.
  const trouble = useCards(() => (data.stage === "mockup" || stuckFor(store, projectId, person) ? troubleFor(store, projectId, person) : undefined));
  const talk = useTalk({ box: boxOf(id), isMain: true, group: `casting:${projectId}`, onHeard: (words) => hear(id, words) });
  const speech = useRef<SpeechField>(null);
  const voice = useRef<HTMLSpanElement>(null);
  const pictures = usePictures(store, id, box);
  const pick = (assetId: string | undefined) => assetId && !isMaking && casting.pick(id, assetId);
  useImperativeHandle(ref, () => ({ hear: () => voice.current?.querySelector("button")?.click(), write: () => speech.current?.focus(), pick: (index) => void pick(side[index]?.assetId) }));
  const ratio = shapeFor(store, person);
  // Only while more of them arrive.
  const isComing = useCards(() => comingFor(store, projectId, person) !== undefined);
  const isFilling = data.stage === "mockup" ? versions.length === 0 || (isComing && versions.length < 3) : isMaking && up?.assetId !== frontOf(data);
  const slots = side.length > 0 ? Math.max(side.length, up?.over ? 2 : isFilling ? 3 : 0) : isFilling ? 3 : 0;
  return (
    <article className="scene-card person-card" {...is("character", id)} ref={box} data-card-now={id} aria-label={data.name} {...pictures}>
      <header>
        <h2>{data.name}</h2>
        {data.stage !== "mockup" && up && up.assetId === frontOf(data) && <small data-ready="">Yours</small>}
        {data.stage === "extra" && <small>An extra</small>}
      </header>
      <div className="person-versions">
        {Array.from({ length: slots }, (_, index) => {
          const version = side[index];
          if (!version) return <span key={index} className="person-coming" data-none={trouble ? "" : undefined}>{trouble ? "" : "Being drawn"}</span>;
          const { assetId } = version;
          const isUp = assetId === up?.assetId;
          // While he holds the key, the one before has the marks he made on it.
          const isOver = assetId === up?.over && (isBefore || !isUp);
          const marks = isUp && note.takeId === assetId ? note.marks : isOver ? (wish?.marks ?? []) : [];
          return (
            <div key={assetId} data-up={isUp ? "" : undefined} data-hidden={isBefore && isUp && up?.over ? "" : undefined}>
              <Picture store={store} assetId={assetId} />
              {isUp ? (
                <Ink marks={marks} ratio={ratio} onDraw={!isMaking && data.stage !== "extra" ? (mark) => draw(id, mark, assetId) : undefined} />
              ) : (
                <>
                  <Ink marks={marks} ratio={ratio} />
                  <BareButton type="button" aria-label={`Version ${versions.indexOf(version) + 1}`} disabled={isMaking} onClick={() => pick(assetId)} />
                </>
              )}
              <b>{versions.indexOf(version) + 1}</b>
            </div>
          );
        })}
        {swipe && <strong className="card-swipe" data-way={swipe.way} style={{ opacity: swipe.far }} data-sure={swipe.far === 1 ? "" : undefined}>{SWIPED[swipe.way]}</strong>}
      </div>
      <Speech key={id} ref={speech} label={`What should change about ${data.name}`} sceneId={id} note={note} talk={talk} asked={wish} trouble={trouble} onDone={onDone} />
      <div className="scene-words person-words">
        <div className="person-who"><EditableText kind="character" id={id} field="backstory" label="Who they are" placeholder="Who they are" multiline /></div>
        <section>
          <h3>How they talk</h3>
          <EditableText kind="character" id={id} field="speechStyle" label="How they talk" placeholder="How they talk" multiline />
          <span ref={voice}><Voice person={person} projectId={projectId} /></span>
        </section>
        {scenes.length > 0 && (
          <section>
            <h3>{data.stage === "mockup" ? (scenes.length === 1 ? "This scene waits for them" : `${scenes.length} scenes wait for them`) : "They are in"}</h3>
            <ol>{scenes.map((scene) => <li key={scene.id}><b>{scene.number}</b> {scene.title || "Untitled"}</li>)}</ol>
          </section>
        )}
        {versions.length > side.length && (
          <footer>
            <div className="card-revisions">
              <h3>All versions</h3>
              <ol>
                {versions.map(({ assetId }, index) => (
                  <li key={assetId}>
                    <BareButton type="button" aria-pressed={assetId === up?.assetId} aria-label={`Version ${index + 1}`} disabled={isMaking} onClick={() => pick(assetId)}><Picture store={store} assetId={assetId} />{index + 1}</BareButton>
                  </li>
                ))}
              </ol>
            </div>
          </footer>
        )}
      </div>
    </article>
  );
}

function Picture({ store, assetId }: { store: Store; assetId: string }) {
  const asset = store.get("asset", assetId)?.data;
  const src = asset && stillOf(asset);
  return src ? <img src={src} alt="" draggable={false} /> : null;
}

/** The first thing they say, in the voice they have for now. */
function Voice({ person, projectId }: { person: Person; projectId: string }) {
  const store = useStore();
  const { sample, line, voice } = useCards(() => {
    const beat = scenesOf(store, projectId).flatMap((scene) => beatsOf(store, scene)).find((one) => one.data.line.trim() && one.data.line.length <= 300 && speaks(one, person));
    const voice = beat ? castingOf(store, projectId).voiceOf(beat) : person.data.voice?.engine === "scratch" ? { engine: "scratch" as const, voiceId: person.data.voice.voiceId, speed: person.data.voice.speed } : undefined;
    const line = beat?.data.line.trim() ?? `Hello. I’m ${person.data.name}.`;
    return { line, voice, sample: voice && roughSample(store, voice, line) };
  });
  if (!voice) return null;
  const make = async () => {
    let id = "";
    for (let attempt = 1; !id || store.get("job", id); attempt += 1) id = await jobIdFor({ projectId, text: line, voice, attempt });
    await store.startJob({ id, type: "voice", projectId, input: { text: line, voice } }).catch(() => store.say("The studio could not be reached, so there is nothing to hear yet."));
  };
  return (
    <>
      <SampleButton label={`Hear ${person.data.name}`} sample={sample?.asset} isMaking={sample?.state === "making"} onMake={() => void make()} />
      <span>“{line}”</span>
      <small>{findVoice(voice)?.name}{voice.speed < 1 ? ", slower" : voice.speed > 1 ? ", faster" : ""}</small>
    </>
  );
}
