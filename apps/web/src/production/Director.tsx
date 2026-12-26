import { useState } from "react";
import type { ProjectFilm } from "../player";
import { useCommands } from "../shell/commands";
import { EditableText } from "../shell/EditableText";
import { useSelect, useStore } from "../store";
import { isLocked, type Shot } from "../story/read";
import { setStatus } from "../story/scenes";
import { Button, IconButton, SegmentedControl, Slider } from "../ui";
import { ArrowLeft } from "../ui/icons";
import { moveWords } from "./prompt";
import { coveredBeats } from "./read";
import { modelFor } from "./recipe";

type DirectorProps = { film: ProjectFilm; shot: Shot; name: string; beatId: string | undefined; onBeat: (id: string) => void; onDone: () => void; /** Where that leads. */ backLabel?: string };

const LONGEST_PAUSE_SECONDS = 4;

/** Framing, a gesture and a pause for one line. The boxes are on the stage, and all of it plays in the rough cut. */
export function Director({ film, shot, name, beatId, onBeat, onDone, backLabel = "Back to the shots" }: DirectorProps) {
  const store = useStore();
  const beats = useSelect((each) => coveredBeats(each, shot));
  const beat = beats.find(({ id }) => id === beatId) ?? beats[0];
  const locked = useSelect((each) => isLocked(each.get("scene", shot.data.sceneId)));
  const fps = useSelect((each) => each.get("project", shot.projectId)?.data.fps ?? 24);
  const { model } = modelFor(store, shot);
  const [pause, setPause] = useState<number>();
  useCommands([{ id: "direct-done", title: backLabel, group: "Takes", keys: "escape", wins: true, run: onDone }]);
  if (!beat) return null;
  const { move, gapFrames } = beat.data;
  const seconds = pause ?? gapFrames / fps;
  const settle = () => {
    if (pause === undefined) return;
    film.setGap({ beatId: beat.id, gapFrames: Math.round(pause * fps), done: true });
    setPause(undefined);
  };
  const takesBoth = model.accepts.start_image && model.accepts.end_image;
  return (
    <section className="director" aria-label={`Direct ${name}`}>
      <header>
        <IconButton label={backLabel} keys="escape" icon={<ArrowLeft />} onClick={onDone} />
        <h2>
          <span className="data">{name}</span> {beat.data.line || beat.data.action || "Direct the camera"}
        </h2>
      </header>
      {beats.length > 1 && (
        <SegmentedControl label="Line" value={beat.id} options={beats.map(({ id }, index) => ({ value: id, label: `Line ${index + 1}` }))} onChange={onBeat} />
      )}
      {locked ? (
        <div className="director-row">
          <h3>Approved</h3>
          <p>This scene is locked.</p>
          <Button onClick={() => setStatus(store, [shot.data.sceneId], "revise")}>Set it to Revise</Button>
        </div>
      ) : (
        <>
          <div className="director-row">
            <h3>Camera</h3>
            <p>{move ? moveWords(move) : "Drag the two frames on the picture. The camera goes from Start to End."}</p>
            {move && (
              <Button look="quiet" onClick={() => store.change("Hold the camera still", (tx) => tx.patch("beat", beat.id, { move: null }))}>
                Hold still
              </Button>
            )}
          </div>
          <div className="director-row">
            <h3>Gesture</h3>
            <EditableText kind="beat" id={beat.id} field="gesture" label="Gesture" placeholder="What they do, such as looks up from the phone" />
          </div>
          <div className="director-row" onPointerUp={settle} onKeyUp={settle} onBlur={settle}>
            <h3>Pause first</h3>
            <Slider
              label="Pause before this line"
              value={seconds}
              max={LONGEST_PAUSE_SECONDS}
              step={1 / 8}
              format={(value) => `${value.toFixed(1)} seconds`}
              onChange={(value) => {
                setPause(value);
                film.setGap({ beatId: beat.id, gapFrames: Math.round(value * fps), done: false });
              }}
            />
            <span className="data">{seconds.toFixed(1)} s</span>
          </div>
          {move && <p className="director-guide">{takesBoth ? `${model.name} gets both framings as its first and last picture.` : model.accepts.start_image ? `${model.name} gets the first framing, and the move in words.` : `${model.name} gets the move in words only.`}</p>}
        </>
      )}
      <Button onClick={() => { const at = film.player.getState().film?.beats.find(({ id }) => id === beat.id); if (at) film.player.playFrom(at.at, 1); }}>
        Play it
      </Button>
    </section>
  );
}
