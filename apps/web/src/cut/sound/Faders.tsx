import { useEffect, useRef } from "react";
import type { Mix } from "../../protocol";
import { Button, SegmentedControl, Slider } from "../../ui";
import { BareButton } from "../../ui/Button";
import type { Desk } from "../desk";
import { TARGETS } from "../edit/freeze";
import { DEFAULT_DUCK_DB, hasVoice, levelOf, setDuck, setLevel, setTarget, SILENT_DB, trackIds, type Voice } from "../edit/mix";

const FADERS: readonly { voice: Voice; label: string }[] = [
  { voice: "dialogue", label: "Dialogue" },
  { voice: "effects", label: "Effects" },
  { voice: "music", label: "Music" },
];
const LOWEST = -30;
const LOUDEST = 6;

/** Decibels as he sees them. The far left is off. */
const levelText = (db: number): string => (db <= LOWEST ? "Off" : db === 0 ? "0" : `${db > 0 ? "+" : "−"}${Math.abs(db)}`);
const toDb = (value: number): number => (value <= LOWEST ? SILENT_DB : value);
const toSlider = (db: number): number => Math.max(LOWEST, Math.round(db));

/** Three levels, and how far the music steps back when somebody speaks. */
export function Faders({ desk, mix }: { desk: Desk; mix: Mix }) {
  const isDead = mix.duckDb <= LOWEST;
  return (
    <section className="faders" aria-label="Levels">
      {FADERS.filter(({ voice }) => hasVoice(mix, voice)).map(({ voice, label }) => (
        <div key={voice} className="fader">
          <Solo desk={desk} mix={mix} voice={voice} label={label} />
          <Slider
            label={`${label} level`}
            min={LOWEST}
            max={LOUDEST}
            value={toSlider(levelOf(mix, voice))}
            format={(value) => `${levelText(value)} decibels`}
            onChange={(value) => desk.nudge(`Set the ${label.toLowerCase()} level`, (edit) => setLevel(edit, voice, toDb(value)))}
          />
          <span className="data">{levelText(levelOf(mix, voice))}</span>
        </div>
      ))}
      {hasVoice(mix, "music") && hasVoice(mix, "dialogue") && (
        <div className="fader">
          <span>Under speech</span>
          <Slider
            label="Music under speech"
            min={LOWEST}
            max={0}
            value={toSlider(mix.duckDb)}
            format={(value) => (value <= LOWEST ? "stops" : `${levelText(value)} decibels`)}
            onChange={(value) => desk.nudge("Set the music under speech", (edit) => setDuck(edit, toDb(value)))}
          />
          <span className="data">{isDead ? "Stops" : levelText(mix.duckDb)}</span>
        </div>
      )}
      {hasVoice(mix, "music") && hasVoice(mix, "dialogue") && (
        <Button look="quiet" aria-pressed={isDead} onClick={() => desk.change(isDead ? "Bring the music back under speech" : "Stop the music when someone speaks", (edit) => setDuck(edit, isDead ? DEFAULT_DUCK_DB : SILENT_DB))}>
          Music stops when someone speaks
        </Button>
      )}
    </section>
  );
}

/** Held down, only this is heard. Letting go brings the rest back, so nothing is ever left soloed. */
function Solo({ desk: { player }, mix, voice, label }: { desk: Desk; mix: Mix; voice: Voice; label: string }) {
  const held = useRef<string[]>([]);
  const release = () => {
    for (const id of held.current) player.setTrack(id, { solo: false });
    held.current = [];
  };
  const press = () => {
    release();
    held.current = trackIds(mix, voice);
    for (const id of held.current) player.setTrack(id, { solo: true });
  };
  const last = useRef(release);
  useEffect(() => {
    last.current = release;
  });
  useEffect(() => () => last.current(), []);
  return (
    <BareButton
      type="button"
      className="solo"
      data-tip={`Hold to hear only the ${label.toLowerCase()}`}
      onPointerDown={(event) => {
        event.currentTarget.setPointerCapture(event.pointerId);
        press();
      }}
      onPointerUp={release}
      onPointerCancel={release}
      onContextMenu={(event) => event.preventDefault()}
      onKeyDown={(event) => event.key === "Enter" && !event.repeat && press()}
      onKeyUp={release}
      onBlur={release}
    >
      {label}
    </BareButton>
  );
}

type Place = "web" | "broadcast";

/** How loud the finished file is, by where it goes. */
export function Loudness({ desk, mix }: { desk: Desk; mix: Mix }) {
  const place: Place = mix.targetLufs > (TARGETS.web + TARGETS.broadcast) / 2 ? "web" : "broadcast";
  return (
    <section className="loudness">
      <span>Loud enough for</span>
      <SegmentedControl<Place>
        label="Loud enough for"
        value={place}
        options={[
          { value: "web", label: "Web" },
          { value: "broadcast", label: "Broadcast" },
        ]}
        onChange={(next) => desk.change("Set the loudness", (edit) => setTarget(edit, TARGETS[next]))}
      />
    </section>
  );
}
