import "./writers.css";
import { useRef } from "react";
import { Doing } from "../crew/Doing";
import { isGoing, useWork } from "../crew/jobs";
import { useCommands } from "../shell/commands";
import { EditableText } from "../shell/EditableText";
import { moveTo } from "../shell/router";
import { IdeaChanged } from "../idea/IdeaChanged";
import { useHold } from "../script/hold/model";
import { useKeptScroll } from "../shell/scroll";
import { writersWords } from "../settings/words";
import { same, useSelect, useStore } from "../store";
import { scenesOf } from "../story/read";
import { Button } from "../ui";
import { useAtWork } from "./at-work";
import { EarlierRounds } from "./EarlierRounds";
import { KeptLines } from "./KeptLines";
import { breakIntoScenes, isScript } from "./own-script";
import { PitchCard } from "./PitchCard";
import { References } from "./References";
import { favorite, keptIn, lastRound, roundOf, startWriters, toggleLine, writersOn } from "./rounds";
import { startFromScript, startRun, writeIt } from "./start";
import { cardInHand, isArrow, walkLines } from "./walk";

/** One to three writers and one idea. He keeps the lines he likes, and one click makes the script. */
export default function PitchRoom({ projectId }: { projectId: string }) {
  const store = useStore();
  const pitches = useSelect((each) => each.list("pitch", projectId));
  const hasScript = useSelect((each) => scenesOf(each, projectId).length > 0);
  const hasOwnScript = useSelect((each) => isScript(each.get("project", projectId)?.data.idea));
  const work = useWork("pitch", projectId).at(-1);
  const scroll = useKeptScroll(`${projectId}/pitches`);
  const top = useRef<HTMLElement>(null);
  const isWriting = isGoing(work);
  const writers = useSelect((each) => writersOn(each, projectId), same);
  const asked = Number(work?.input.round ?? 0);
  // The cards are dealt the moment he asks, before the studio has made them.
  const round = Math.max(lastRound(pitches), isWriting ? asked : 0);
  const cards = roundOf(pitches, round);
  const best = favorite(cards);
  const another = () => {
    startWriters(store, projectId);
    top.current?.scrollIntoView({ block: "start" });
  };
  const write = (pitchId: string) => {
    writeIt(store, projectId, pitchId);
    moveTo({ view: undefined });
  };
  /** The writers are at one table, and he only looks at their drafts from the side. */
  const isHeld = useHold(projectId) !== undefined && !hasScript;
  /** A script is on its way already, and another one would write over it. */
  const atWork = useAtWork(projectId);
  const isMaking = atWork !== undefined && atWork.view === undefined;
  /** Everything from here to the drawings. He reads along where the script will be. */
  const start = () => {
    startRun(store, projectId);
    moveTo({ view: undefined });
  };
  const takeMine = () => {
    if (hasScript) breakIntoScenes(store, projectId, "idea");
    else startFromScript(store, projectId);
    moveTo({ view: undefined });
  };
  const table = useRef<HTMLElement>(null);
  const pick = () => {
    const pitch = best ?? cards[cardInHand(table.current)];
    if (pitch?.data.status === "ready") write(pitch.id);
  };
  useCommands([
    ...(isWriting || (isMaking && round === 0) ? [] : [{ id: "another-round", title: round > 0 ? "Another round of pitches" : "Start the writers", group: "Writing", keys: "r", words: "writers again more", run: round > 0 ? another : start }]),
    ...(hasOwnScript && !isMaking ? [{ id: "use-idea", title: "Use the idea as the script", group: "Writing", words: "mine scenes", run: takeMine }] : []),
    // Return keeps the line he is on, because it is a button.
    { id: "pitch-lines", title: "Go from line to line", group: "Writing", keys: ["arrowup", "arrowdown", "arrowleft", "arrowright"], keyOnly: true, wins: true, run: (event) => isArrow(event?.key) && walkLines(table.current, event.key) },
    { id: "write-pitch", title: "Write the one you like", group: "Writing", keys: "w", wins: true, run: pick },
  ]);

  return (
    <div className="pitches" ref={scroll}>
      <header className="pitches-head" ref={top}>
        <div className="pitches-idea">
          <EditableText kind="project" id={projectId} field="idea" label="The idea" placeholder="What’s the idea?" multiline />
        </div>
        <div className="pitches-act">
          <Button look="quiet" onClick={() => moveTo({ view: "idea" })}>
            The idea as a page
          </Button>
          {(isHeld || (isMaking && !hasScript)) && (
            <Button look="quiet" onClick={() => moveTo({ view: undefined })}>
              Back to the writers
            </Button>
          )}
          <Button look="quiet" onClick={() => moveTo({ view: hasScript ? undefined : "blank" })}>
            {hasScript ? "Back to the script" : "Write it myself"}
          </Button>
          {!isWriting && round > 0 && (
            <Button keys="r" onClick={another}>
              Another round
            </Button>
          )}
          {hasOwnScript && !isMaking && (
            <Button look="quiet" onClick={takeMine}>
              Use it as the script, without the writers
            </Button>
          )}
        </div>
      </header>
      <IdeaChanged projectId={projectId} />
      <References projectId={projectId} />
      {round === 0 && !isMaking && (
        <div className="pitches-none">
          <p>{writersWords(writers.length)}, one script and a drawing for every scene. You can walk away.</p>
          <Button look="primary" keys="r" onClick={start}>
            Start the writers
          </Button>
        </div>
      )}
      {round > 0 && (
        <section className="deal" ref={table} key={round} aria-label={`Round ${round}`}>
          {Array.from({ length: Math.max(cards.length, isWriting ? writers.length : 0) }, (_, seat) => {
            const pitch = cards[seat];
            return (
              <PitchCard
                key={seat}
                seat={seat}
                pitch={pitch}
                onKeep={(lineId) => pitch && toggleLine(store, pitch.id, lineId)}
                onWrite={() => pitch && write(pitch.id)}
              />
            );
          })}
        </section>
      )}
      {isWriting && cards.length === 0 && <Doing work={work} fallback="The writers are sitting down" />}
      <EarlierRounds pitches={pitches} before={round} onKeep={(pitchId, lineId) => toggleLine(store, pitchId, lineId)} onWrite={write} />
      <KeptLines kept={keptIn(pitches)} best={best} onLetGo={(pitchId, lineId) => toggleLine(store, pitchId, lineId)} onWrite={write} />
    </div>
  );
}
