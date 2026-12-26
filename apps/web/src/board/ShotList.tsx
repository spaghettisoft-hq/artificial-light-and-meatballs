import { memo, type ReactNode, useRef, useState } from "react";
import { peopleOf } from "../film";
import { useSortable } from "../motion";
import { peopleIn } from "../production/read";
import { toggleCharacter } from "../production/shots";
import { useFps, useSceneFrames } from "../script/hooks";
import { useScript } from "../script/ui-state";
import { EditableText } from "../shell/EditableText";
import { useKeptScroll } from "../shell/scroll";
import { useEntity, useSelect, useStore } from "../store";
import { formatLength, parseLength } from "../story/length";
import { beatsOf, isLocked, type Scene, type Shot, shotLetter, shotsOf } from "../story/read";
import { addFirstShots, addShot, moveShot, toggleBeat } from "../story/shots";
import { Button, IconButton, MenuList } from "../ui";
import { BareButton } from "../ui/Button";
import { Plus, X } from "../ui/icons";
import { is } from "../ui/is";

/** Every shot the film needs, by scene. A shot covers one line or several. */
export function ShotList({ ids, top }: { ids: readonly string[]; /** Over the first scenes, and it scrolls with them. */ top?: ReactNode }) {
  const { projectId } = useScript();
  const store = useStore();
  const scroll = useKeptScroll(`${projectId}/board/shots`);
  const hasShots = useSelect((each) => each.list("shot", projectId).length > 0);
  return (
    <div className="room-scroll" ref={scroll}>
      {top}
      <div className="shot-list">
        {!hasShots && (
          <p className="shots-none">
            No shots yet.
            <Button look="primary" onClick={() => addFirstShots(store, ids)}>
              Start with one for each scene
            </Button>
          </p>
        )}
        {ids.map((id, index) => (
          <SceneShots key={id} id={id} number={index + 1} />
        ))}
      </div>
    </div>
  );
}

const SceneShots = memo(function SceneShots({ id, number }: { id: string; number: number }) {
  const store = useStore();
  const { projectId } = useScript();
  const scene = useEntity("scene", id);
  const shotIds = useSelect((each) => (scene ? shotsOf(each, scene).map((shot) => shot.id) : []));
  const frames = useSceneFrames(projectId, id);
  const fps = useFps(projectId);
  const list = useRef<HTMLOListElement>(null);
  const sortable = useSortable({
    ids: shotIds,
    axis: "y",
    name: (shotId) => `Shot ${number}${shotLetter(shotIds.indexOf(shotId))}`,
    onMove: (shotId, to) => scene && moveShot(store, scene, shotId, to),
  });
  if (!scene) return null;
  const add = () => {
    const made = addShot(store, scene);
    requestAnimationFrame(() => list.current?.querySelector<HTMLElement>(`[data-shot="${made}"] textarea`)?.focus());
  };
  return (
    <section className="scene-shots" aria-label={scene.data.title || `Scene ${number}`}>
      <header>
        <span className="data">{number}</span>
        <div>
          <h2>{scene.data.title || "Untitled scene"}</h2>
          <Button look="quiet" icon={<Plus />} onClick={add}>
            Shot
          </Button>
        </div>
        <span className="data">{formatLength(frames, fps)}</span>
      </header>
      <ol ref={list}>
        {shotIds.map((shotId, index) => (
          <li key={shotId} {...sortable.item(shotId)} data-shot={shotId} {...is("shot", shotId)}>
            <ShotRow id={shotId} name={`${number}${shotLetter(index)}`} scene={scene} />
          </li>
        ))}
      </ol>
    </section>
  );
});

function ShotRow({ id, name, scene }: { id: string; name: string; scene: Scene }) {
  const store = useStore();
  const shot = useEntity("shot", id);
  if (!shot) return null;
  return (
    <div className="shot">
      <span className="shot-name data">{name}</span>
      <Covers shot={shot} scene={scene} />
      <div className="shot-camera">
        <EditableText kind="shot" id={id} field="camera" label={`Camera for ${name}`} placeholder="How we see it" />
      </div>
      <People shot={shot} />
      <Length shot={shot} />
      {isLocked(scene) ? (
        // The rest of a shot stays open, so an approved scene can be made. Without the shot its picture would go.
        <span />
      ) : (
        <IconButton label="Delete shot" icon={<X />} className="shot-delete" onClick={() => store.change("Delete shot", (tx) => tx.delete(id))} />
      )}
      <div className="shot-prompt">
        <EditableText kind="shot" id={id} field="prompt" label={`Prompt for ${name}`} placeholder="What to ask for" multiline />
      </div>
    </div>
  );
}

/** The lines a shot is on screen for. Press to change them. */
function Covers({ shot, scene }: { shot: Shot; scene: Scene }) {
  const store = useStore();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const beats = useSelect((each) => beatsOf(each, scene));
  const covered = beats.filter((beat) => shot.data.beatIds.includes(beat.id));
  const words = (line: string, action: string) => line || action || "An empty line";
  return (
    <>
      <BareButton ref={button} type="button" className="shot-covers" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(true)}>
        {covered.length === 0 && <span className="shot-none">Which lines?</span>}
        {covered.map((beat) => (
          <span key={beat.id}>
            {beat.data.speaker && <small>{beat.data.speaker}</small>} {words(beat.data.line, beat.data.action)}
          </span>
        ))}
      </BareButton>
      <MenuList
        open={open}
        onClose={() => setOpen(false)}
        anchor={button}
        label="Lines this shot covers"
        items={beats.map((beat) => ({
          id: beat.id,
          label: words(beat.data.line, beat.data.action),
          checked: shot.data.beatIds.includes(beat.id),
          toggles: true,
          onSelect: () => toggleBeat(store, shot, beat.id),
        }))}
      />
    </>
  );
}

/** Who is in it. Only offered once there is a cast. */
function People({ shot }: { shot: Shot }) {
  const store = useStore();
  const button = useRef<HTMLButtonElement>(null);
  const [open, setOpen] = useState(false);
  const cast = useSelect((each) => peopleOf(each.list("character"), each.get("project", shot.projectId)));
  const inIt = useSelect((each) => peopleIn(each, shot).map(({ id }) => id).join());
  if (cast.length === 0) return <span />;
  const isIn = (id: string) => inIt.split(",").includes(id);
  const names = cast.filter(({ id }) => isIn(id)).map(({ data }) => data.name);
  return (
    <>
      <BareButton ref={button} type="button" className="shot-people" aria-haspopup="menu" aria-expanded={open} onClick={() => setOpen(true)}>
        {names.length > 0 ? names.join(", ") : <span className="shot-none">Who?</span>}
      </BareButton>
      <MenuList
        open={open}
        onClose={() => setOpen(false)}
        anchor={button}
        label="Who is in this shot"
        items={cast.map(({ id, data }) => ({ id, label: data.name, checked: isIn(id), ...(isIn(id) && !shot.data.characterIds.includes(id) && { detail: "speaks" }), toggles: true, onSelect: () => toggleCharacter(store, shot, id) }))}
      />
    </>
  );
}

function Length({ shot }: { shot: Shot }) {
  const store = useStore();
  const fps = useFps(shot.projectId ?? "");
  const shown = `${(shot.data.frames / fps).toFixed(1).replace(/\.0$/, "")}s`;
  return (
    <input
      key={shown}
      className="shot-length data"
      aria-label="Length"
      defaultValue={shown}
      onFocus={(event) => event.target.select()}
      onKeyDown={(event) => {
        if (event.key === "Enter") event.currentTarget.blur();
      }}
      onBlur={(event) => {
        // It shows tenths of a second, and the shot may be more exact than that. Looking must not round it.
        const frames = event.target.value === shown ? null : parseLength(event.target.value, fps);
        if (frames) store.change("Change shot length", (tx) => tx.patch("shot", shot.id, { frames }));
        event.target.value = shown;
      }}
    />
  );
}
