import { useRef, useState, useSyncExternalStore } from "react";
import { Picker } from "../../library/Picker";
import { posterOf } from "../../media";
import type { Section } from "../../protocol";
import { useCommands } from "../../shell/commands";
import { useEntity, useSelect, useStore } from "../../store";
import { Button, IconButton, KeyHint } from "../../ui";
import { BareButton } from "../../ui/Button";
import { Plus, Scissors, Trash2, Type } from "../../ui/icons";
import { does } from "../../ui/is";
import type { CardSection } from "../cards/styles";
import { CardPanel } from "../cards/CardPanel";
import type { Desk } from "../desk";
import { shotAt, shotsOf } from "../edit/shots";
import { FixNews } from "../postfx/FixClip";
import { extraClipActions } from "./clip-actions";
import { stripLesson } from "./first-time";
import { RegenerateButton, RegenerateNews, useRegenerate } from "./Regenerate";
import { addFile, addTitle, cutHere, shotCommands, showTake, takeOut } from "./shot-commands";
import { shotFor, takesFor } from "./takes";

/** The shot on screen, and what can be done to it. There is no selecting: the playhead is the selection. */
export function ShotPanel({ desk, projectId }: { desk: Desk; projectId: string }) {
  const store = useStore();
  const section = useShot(desk);
  const scene = useEntity("scene", section?.sceneId)?.data.title;
  const takes = useSelect((each) => takesFor(each, projectId, section));
  const [adding, setAdding] = useState(false);
  const add = useRef<HTMLButtonElement>(null);
  const knowsStrip = stripLesson.useKnows();
  const picture = section && section.type !== "card" ? section : undefined;
  const shown = picture?.assetId;
  const shot = useSelect((each) => shotFor(each, projectId, section));
  const { standing, canAsk, ask } = useRegenerate(projectId, shot);
  // A card shows none of them, so one alone is nothing to choose from.
  const hasOthers = picture ? takes.some(({ data }) => data.assetId !== shown) : takes.length > 1;
  const isBusy = standing.type === "running" || standing.type === "unknown";
  const clip = picture && { desk, projectId, section: picture, shot };
  const extras = clip ? extraClipActions.filter(({ isFor }) => isFor?.(clip) ?? true) : [];

  useCommands([
    ...shotCommands(desk),
    { id: "cut-add", title: "Add a shot from the library", group: "Cutting", keys: "a", words: "clip insert", run: () => setAdding(true) },
    ...(canAsk ? [{ id: "cut-regenerate", title: "Regenerate this clip", group: "Cutting", keys: "shift+t", words: "another take again new generate shoot", spends: true, run: ask }] : []),
    ...takes.map((take, index) => ({
      id: `cut-take-${index + 1}`,
      title: `Show take ${take.data.number}`,
      group: "Cutting",
      keys: String(index + 1),
      run: () => showTake(desk, store, take.data.assetId, take.data.number),
    })),
  ]);
  if (!section) return null;
  return (
    <div className="cut-shot">
      <header className="shot-head">
        <h2>{section.type === "card" ? "Card" : scene || "Shot"}</h2>
        <ShotLength desk={desk} />
      </header>
      {section.type === "card" && <CardPanel desk={desk} projectId={projectId} card={section satisfies CardSection} />}
      {hasOthers && (
        <ul className="shot-takes" aria-label="Takes of this shot">
          {takes.map((take, index) => (
            <li key={take.id}>
              <BareButton type="button" aria-pressed={take.data.assetId === shown} aria-label={`Take ${take.data.number}`} onClick={() => showTake(desk, store, take.data.assetId, take.data.number)}>
                <Poster assetId={take.data.assetId} />
                <KeyHint keys={String(index + 1)} />
              </BareButton>
            </li>
          ))}
        </ul>
      )}
      <div className="shot-tools" role="group" aria-label="Edit">
        <Button look="quiet" icon={<Scissors />} keys="s" onClick={() => cutHere(desk)}>
          Split
        </Button>
        <Button look="quiet" icon={<Type />} keys="t" onClick={() => addTitle(desk)}>
          Title
        </Button>
        <Button ref={add} look="quiet" icon={<Plus />} keys="a" aria-haspopup="dialog" onClick={() => setAdding(true)}>
          Shot
        </Button>
        <IconButton label="Take this shot out" keys="backspace" icon={<Trash2 />} onClick={() => takeOut(desk)} />
      </div>
      {clip && ((shot && !isBusy) || extras.length > 0) && (
        <div className="shot-tools" role="group" aria-label="This clip">
          {shot && !isBusy && <RegenerateButton ask={ask} isDisabled={!canAsk} />}
          {extras.map(({ id, label, icon, does: what, run }) => (
            <Button key={id} look="quiet" icon={icon} onClick={() => run(clip)} {...does(what)}>
              {label}
            </Button>
          ))}
        </div>
      )}
      {shot && <RegenerateNews projectId={projectId} shot={shot} standing={standing} />}
      {shown && <FixNews projectId={projectId} assetId={shown} />}
      {!knowsStrip && <p className="shot-hint">Drag the end of a shot to trim it. Hold a shot to pick it up and move it.</p>}
      <Picker
        anchor={add}
        open={adding}
        onClose={() => setAdding(false)}
        label="Add a shot"
        kinds={["asset"]}
        projectId={projectId}
        onPick={({ ids }) => {
          setAdding(false);
          for (const id of ids) addFile(desk, store, id);
        }}
      />
    </div>
  );
}

function Poster({ assetId }: { assetId: string }) {
  const asset = useEntity("asset", assetId);
  const poster = asset && posterOf(asset.data);
  return poster ? <img src={poster} alt="" draggable={false} /> : <span />;
}

/** Changes only when another shot comes on screen, or this one changes. */
function useShot(desk: Desk): Section | undefined {
  return useSyncExternalStore(
    (notify) => {
      const stops = [desk.player.onFrame(notify), desk.subscribe(notify)];
      return () => stops.forEach((stop) => stop());
    },
    () => desk.edit && shotAt(desk.edit, desk.player.frame)?.section,
  );
}

function ShotLength({ desk }: { desk: Desk }) {
  const text = useSyncExternalStore(
    (notify) => {
      const stops = [desk.player.onFrame(notify), desk.subscribe(notify)];
      return () => stops.forEach((stop) => stop());
    },
    () => {
      const { edit, fps, player } = desk;
      const shot = edit && shotAt(edit, player.frame);
      const place = edit && shot ? shotsOf(edit).findIndex(({ section }) => section.id === shot.section.id) + 1 : 0;
      return shot ? `${place} of ${edit?.sections.length} · ${(shot.section.frames / fps).toFixed(2)}s` : "";
    },
  );
  return <span className="data">{text}</span>;
}
