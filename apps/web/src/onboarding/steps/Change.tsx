import { type MouseEvent, useMemo } from "react";
import { type FilmPlayer, useOnStage, usePlayerState, useProjectFilm } from "../../player";
import type { EntityOf } from "../../protocol";
import { EditableText } from "../../shell/EditableText";
import { isTouch } from "../../shell/touch";
import { useSelect, useStore } from "../../store";
import { beatsOf } from "../../story/read";
import { Button, formatTimecode, KeyHint } from "../../ui";
import { BareButton } from "../../ui/Button";
import { holdLonger, moveIn, pointIn } from "../edits";
import { Next } from "../Next";

type ChangeProps = { projectId: string; isChanged: boolean; onNext: () => void };

/** The first edits, on the film itself. ALM makes them in code, so they need no model, no download and no network. */
export function Change({ projectId, isChanged, onNext }: ChangeProps) {
  const beat = useSelect((store) => {
    const [scene] = store.list("scene", projectId);
    return scene && beatsOf(store, scene)[0];
  });
  return (
    <>
      <h1>Move in on it.</h1>
      <p>Click whatever matters in the picture, and the camera goes there while you watch — all in code, for $0.</p>
      {beat && <Edits projectId={projectId} beat={beat} />}
      <div className="welcome-ways">
        <Next onPress={onNext} isOff={!isChanged}>
          Continue
        </Next>
      </div>
      {!isTouch() && (
        <p className="welcome-small">
          <KeyHint keys="space" /> plays it. <KeyHint keys="mod+z" /> takes back whatever you did last.
        </p>
      )}
    </>
  );
}

/** From the first frame, so that all of the change shows. */
function replay(player: FilmPlayer): void {
  player.seek(0);
  player.play();
}

function Edits({ projectId, beat }: { projectId: string; beat: EntityOf<"beat"> }) {
  const store = useStore();
  const film = useProjectFilm(projectId);
  const { player } = film;
  const { id } = beat;
  const span = usePlayerState(player).film?.beats.find((each) => each.id === id);
  const over = useMemo(() => {
    const aim = (event: MouseEvent<HTMLElement>) => {
      // The picture under it is the play button.
      event.stopPropagation();
      const button = event.currentTarget;
      const { left, top, width, height } = button.getBoundingClientRect();
      // A key press has no place, so it goes to the middle.
      const isPlace = event.detail > 0 && width > 0;
      const at = isPlace ? { x: (event.clientX - left) / width, y: (event.clientY - top) / height } : { x: 0.5, y: 0.5 };
      moveIn(store, id, pointIn(player.getState().film, player.frame, at));
      replay(player);
      // Return goes on from here, and would press this again.
      if (isPlace) button.blur();
    };
    return <BareButton type="button" className="welcome-aim" aria-label="The picture. Click whatever the camera should move in on" onClick={aim} onDoubleClick={(event) => event.stopPropagation()} />;
  }, [store, player, id]);
  useOnStage(film, useMemo(() => ({ over }), [over]));
  return (
    <div className="welcome-edits">
      <div>
        <h2>What is said</h2>
        <EditableText kind="beat" id={id} field="line" label="Line" className="welcome-line" placeholder="What do we hear?" />
      </div>
      <div className="welcome-hold">
        <Button
          onClick={() => {
            if (!span) return;
            holdLonger(store, id, span.frames);
            replay(player);
          }}
        >
          Hold it longer
        </Button>
        {span && <span className="data">{formatTimecode(span.frames, player.getState().film?.fps ?? 24)}</span>}
      </div>
    </div>
  );
}
