import { useCallback, useEffect, useRef, useState } from "react";
import { CAMERA_MOVES, LENSES, type PrevisControl, type PrevisFraming, SHOT_SIZES } from "../protocol";
import { useCommands } from "../shell/commands";
import { same, useSelect, useStore } from "../store";
import { isLocked, type Scene, shotsOf } from "../story/read";
import { setStatus } from "../story/scenes";
import { Button, SegmentedControl, Slider } from "../ui";
import { BareButton } from "../ui/Button";
import { does } from "../ui/is";
import { filmIn3d, isIn3d, previsNews, type PrevisNews, putStills, setControl, setFraming, showAs, stillsIn } from "./previs";
import { canDrawShot } from "../production/stills";
import { drawStills } from "../production/rechain";
import type { VisualMode } from "./visual-mode";

const MODES = [{ value: "keyframe", label: "Stills" }, { value: "previs-3d", label: "3D Previs" }] as const satisfies readonly { value: VisualMode; label: string }[];
const SIZE_NAMES: Record<(typeof SHOT_SIZES)[number], string> = { WS: "Wide", MS: "Medium", MCU: "Closer", CU: "Close-up" };
const MOVE_NAMES: Record<(typeof CAMERA_MOVES)[number], string> = { static: "Still", pushIn: "Push in", pullOut: "Pull out", dollyTrack: "Track", orbit: "Orbit", pan: "Pan", tilt: "Tilt", crane: "Crane" };
const USUAL_LENS = 35;
/** The longer side of a full-frame picture, in millimeters. */
const SENSOR = 36;

/** Stills or 3D, and in 3D everything he can turn. The clip plays on the stage like anything else in the film. */
export function PrevisPanel({ scene }: { scene: Scene }) {
  const store = useStore();
  const locked = isLocked(scene);
  const in3d = isIn3d(scene);
  useCommands(locked ? [] : [{ id: "show-3d", title: in3d ? "Show its stills" : "Show it in 3D", group: "Scenes", words: "previs space camera mannequin stills keyframe", run: () => showAs(store, scene, in3d ? "keyframe" : "previs-3d") }]);
  // An approved scene stays as it is, so there is nothing to choose.
  if (locked && !in3d) return null;
  return (
    <section className="previs" aria-label="How the scene looks">
      {locked ? <h3>3D Previs</h3> : <SegmentedControl label="How the scene looks" value={in3d ? "previs-3d" : "keyframe"} options={MODES} onChange={(mode) => showAs(store, scene, mode)} />}
      {in3d && <Shot scene={scene} locked={locked} />}
    </section>
  );
}

function Shot({ scene, locked }: { scene: Scene; locked: boolean }) {
  const store = useStore();
  const news = useSelect((each) => previsNews(each, scene), same);
  const stills = useSelect((each) => stillsIn(each, scene).length);
  const canDraw = useSelect((each) => {
    const shots = shotsOf(each, scene);
    return shots.length === 0 || shots.some((shot) => canDrawShot(each, shot));
  });
  const { previs } = scene.data;
  if (!previs) return null;
  const { spec, diagnostics = [], usedSoftwareGl } = previs;
  const { framing = {}, camera, width, height } = spec.shot;
  const people = spec.assets.filter(({ source }) => source.type !== "particles");
  const lens = framing.lens ?? USUAL_LENS;
  const fov = Math.round((2 * Math.atan(((SENSOR / 2) * Math.min(1, height / width)) / lens) * 180) / Math.PI);
  return (
    <>
      {locked ? (
        <p className="previs-news">
          This scene is approved.
          <Button look="quiet" onClick={() => setStatus(store, [scene.id], "revise")}>Set it to Revise</Button>
        </p>
      ) : (
        <News news={news} onFilm={() => filmIn3d(store, scene)} />
      )}
      {/* What is said about a shot counts for that very shot. */}
      {diagnostics.length > 0 && news?.type !== "old" && (
        <ul className="previs-trouble" aria-label="What won’t look right">
          {diagnostics.map(({ kind, thing, from, what, fix }) => (
            <li key={`${kind}/${thing}/${from}`}>
              <strong>{what.replace(/^./, (letter) => letter.toUpperCase())}.</strong> {fix}
            </li>
          ))}
        </ul>
      )}
      <fieldset className="previs-shot" disabled={locked}>
        {people.length > 1 && <Choice label="Camera on" value={framing.subject ?? people[0]?.id} options={people.map(({ id, name }) => [id, name || id])} onChange={(subject) => setFraming(store, scene, { subject })} />}
        <Choice label="Size" value={framing.size ?? (camera ? undefined : "MS")} options={SHOT_SIZES.map((size) => [size, SIZE_NAMES[size]])} onChange={(size) => setFraming(store, scene, { size })} />
        <Turned label="Lens" value={lens} min={LENSES.min} max={LENSES.max} step={1} says={(value) => `${value} mm`} onSettle={(value) => setFraming(store, scene, { lens: value })} />
        <p className="previs-hint data">{fov}° from top to bottom</p>
        <Choice label="Move" value={framing.move ?? "static"} options={CAMERA_MOVES.map((move) => [move, MOVE_NAMES[move]] as const)} onChange={(move: NonNullable<PrevisFraming["move"]>) => setFraming(store, scene, { move })} />
        {spec.controls?.map((control) => <Control key={control.id} control={control} onChange={(value) => setControl(store, scene, control.id, value)} />)}
      </fieldset>
      {!locked && stills > 0 && (
        <Button look="quiet" onClick={() => putStills(store, scene)} {...does("Puts the first 3D frame of each line on it as its still. One undo takes all of them back.")}>
          Use its frames as stills
        </Button>
      )}
      {!locked && stills > 0 && canDraw && (
        <Button look="quiet" onClick={() => drawStills(store, scene)} {...does("Draws a still in the look of the film from the first 3D frame of each shot, one after the other, so the room and the people stay the same. It costs nothing.")}>
          Draw stills from its frames
        </Button>
      )}
      {usedSoftwareGl && <p className="previs-hint">Filmed without the graphics card. It looks the same and takes longer.</p>}
    </>
  );
}

function News({ news, onFilm }: { news: PrevisNews | undefined; onFilm: () => void }) {
  if (news?.type === "filming") {
    return (
      <p className="previs-news" role="status">
        Filming in 3D <span className="data">{Math.round(news.fraction * 100)}%</span>
      </p>
    );
  }
  const words = news === undefined ? "" : news.type === "failed" ? news.words : news.type === "new" ? "It isn’t filmed yet." : news.type === "old" ? "You changed the shot. The film still has the one before." : "The scene has another length now.";
  return (
    <p className="previs-news" role="status">
      {words}
      <Button look={news ? "primary" : "quiet"} onClick={onFilm} {...does("Films this scene in rough 3D on this computer. It costs nothing.")}>
        {news === undefined || news.type === "old" || news.type === "longer" ? "Film it again" : news.type === "failed" ? "Try again" : "Film it"}
      </Button>
    </p>
  );
}

type ChoiceProps<T extends string> = { label: string; value: T | undefined; options: readonly (readonly [value: T, name: string])[]; onChange: (value: T) => void };

/** One of a few that wrap onto the next line, where the panel is too narrow for all of them. */
function Choice<T extends string>({ label, value, options, onChange }: ChoiceProps<T>) {
  return (
    <div className="previs-row">
      <h3 aria-hidden="true">{label}</h3>
      <div role="radiogroup" aria-label={label} className="previs-choice">
        {options.map(([each, name]) => (
          <BareButton key={each} type="button" role="radio" aria-checked={each === value} onClick={() => each !== value && onChange(each)}>
            {name}
          </BareButton>
        ))}
      </div>
    </div>
  );
}

const SETTLE_MS = 600;
type TurnedProps = { label: string; value: number; min: number; max: number; step: number; says: (value: number) => string; onSettle: (value: number) => void };

/** A slider that is one step for him however long he drags it: when he lets go, or a moment after its last change. */
function Turned({ label, value, min, max, step, says, onSettle }: TurnedProps) {
  const [draft, setDraft] = useState<number>();
  const latest = useRef({ draft, value, onSettle });
  useEffect(() => {
    latest.current = { draft, value, onSettle };
  });
  const settle = useCallback(() => {
    const now = latest.current;
    if (now.draft === undefined) return;
    latest.current = { ...now, draft: undefined };
    setDraft(undefined);
    if (now.draft !== now.value) now.onSettle(now.draft);
  }, []);
  useEffect(() => {
    if (draft === undefined) return undefined;
    const timer = window.setTimeout(settle, SETTLE_MS);
    return () => window.clearTimeout(timer);
  }, [draft, settle]);
  // Leaving the scene in the middle of it is letting go as well.
  useEffect(() => settle, [settle]);
  return (
    <div className="previs-row" onPointerUp={settle} onBlur={settle}>
      <h3 aria-hidden="true">{label}</h3>
      <Slider label={label} value={draft ?? value} min={min} max={max} step={step} format={says} onChange={setDraft} />
      <span className="data">{says(draft ?? value)}</span>
    </div>
  );
}

/** Something that whoever wrote the code of the shot left for him to turn. */
function Control({ control, onChange }: { control: PrevisControl; onChange: (value: number | string | boolean) => void }) {
  const { label, value } = control;
  switch (control.type) {
    case "number": {
      const step = (control.max - control.min) / 100 || 1;
      return <Turned label={label} value={control.value} min={control.min} max={control.max} step={step} says={(now) => String(Number(now.toPrecision(3)))} onSettle={onChange} />;
    }
    case "choice":
      return <Choice label={label} value={control.value} options={control.options.map((option) => [option, option])} onChange={onChange} />;
    case "toggle":
      return (
        <label className="previs-row">
          <h3>{label}</h3>
          <input type="checkbox" checked={control.value} onChange={(event) => onChange(event.target.checked)} />
        </label>
      );
    case "color":
      return (
        <label className="previs-row">
          <h3>{label}</h3>
          <Picker value={String(value)} onPick={onChange} />
        </label>
      );
    default: {
      const _exhaustive: never = control;
      return _exhaustive;
    }
  }
}

/** The browser says `change` once he is done picking. React's own comes with every step on the way. */
function Picker({ value, onPick }: { value: string; onPick: (value: string) => void }) {
  const input = useRef<HTMLInputElement>(null);
  const latest = useRef(onPick);
  useEffect(() => {
    latest.current = onPick;
  });
  useEffect(() => {
    const { current } = input;
    if (current) current.value = value;
  }, [value]);
  useEffect(() => {
    const { current } = input;
    const done = () => current && latest.current(current.value);
    current?.addEventListener("change", done);
    return () => current?.removeEventListener("change", done);
  }, []);
  return <input type="color" ref={input} defaultValue={value} />;
}
