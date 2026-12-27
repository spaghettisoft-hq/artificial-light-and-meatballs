import "./audio.css";
import { type ReactNode, useId, useRef, useState } from "react";
import type { Control, Controls, ControlValue } from "../../../../engines/audio/manifest.ts";
import { REFERENCE } from "../../../../engines/audio/manifest.ts";
import { Picker } from "../library/Picker";
import { bareName } from "../media";
import { useEntity, useStore } from "../store";
import { Button, IconButton, Slider } from "../ui";
import { BareButton } from "../ui/Button";
import { X } from "../ui/icons";
import { does } from "../ui/is";
import { canLend } from "./recordings";
import { type Setting, setValue } from "./values";

type ModelControlsProps = { /** From the model's own entry in the catalog. */ controls: Controls; setting: Setting; onChange: (setting: Setting) => void; projectId: string | null };

/**
 * Everything that can be set about a model, drawn from what the model says about itself. Nothing in here knows any model by name, so a
 * new one needs no new page.
 */
export function ModelControls({ controls, setting, onChange, projectId }: ModelControlsProps) {
  return (
    <div className="model-controls">
      {Object.entries(controls).map(([name, control]) => {
        const set = (value: ControlValue | undefined) => onChange(setValue(setting, name, value));
        if (name === REFERENCE) return <Reference key={name} control={control} setting={setting} onChange={onChange} projectId={projectId} />;
        return <One key={name} control={control} value={setting.values[name]} onSet={set} />;
      })}
    </div>
  );
}

type OneProps = { control: Control; value: ControlValue | undefined; onSet: (value: ControlValue | undefined) => void };

function One({ control, value, onSet }: OneProps) {
  switch (control.type) {
    case "boolean":
      return (
        <label className="model-control-check">
          <input type="checkbox" checked={Boolean(value ?? control.default ?? false)} onChange={({ target }) => onSet(target.checked)} />
          <span>
            {control.title}
            {control.description && <small>{control.description}</small>}
          </span>
        </label>
      );
    case "array":
      return control.items.enum ? <Choices control={control} all={control.items.enum} most={control.maxItems ?? Infinity} chosen={listOf(value ?? control.default)} onChoose={(chosen) => onSet(chosen.length > 0 ? chosen : undefined)} /> : <Words control={control} value={listOf(value ?? control.default).join(", ")} onSet={(words) => onSet(words ? words.split(",").map((one) => one.trim()).filter(Boolean) : undefined)} />;
    case "string":
      return control.enum ? <Choices control={control} all={control.enum} most={1} chosen={listOf(value ?? control.default)} onChoose={([one]) => onSet(one)} /> : <Words control={control} value={String(value ?? control.default ?? "")} onSet={(words) => onSet(words.trim() ? words : undefined)} />;
    default:
      return <Amount control={control} value={value} onSet={onSet} />;
  }
}

const listOf = (value: unknown): string[] => (Array.isArray(value) ? value.map(String) : value === undefined ? [] : [String(value)]);

function Row({ control, id, end, children }: { control: Control; id?: string; end?: ReactNode; children: ReactNode }) {
  return (
    <div className="model-control">
      <div className="model-control-name">
        <span id={id}>{control.title}</span>
        {end}
      </div>
      {children}
      {control.description && <small>{control.description}</small>}
    </div>
  );
}

type AmountProps = { control: Extract<Control, { type: "number" | "integer" }>; value: ControlValue | undefined; onSet: OneProps["onSet"] };
/** More steps than this and nobody finds one with a hand. */
const MOST_STEPS = 1_000;
/** Over a range as wide as this, nobody means a tenth. */
const WIDE = 20;

function Amount({ control, value, onSet }: AmountProps) {
  const { title, type, minimum, maximum, default: usual } = control;
  const isWide = minimum !== undefined && maximum !== undefined && maximum - minimum >= WIDE;
  const step = control.multipleOf ?? (type === "integer" || isWide ? 1 : 0.1);
  const now = typeof value === "number" ? value : usual;
  const reset = value !== undefined && <IconButton label={`Leave ${title.toLowerCase()} to the model`} icon={<X />} onClick={() => onSet(undefined)} />;
  if (minimum === undefined || maximum === undefined || (maximum - minimum) / step > MOST_STEPS) {
    const read = (text: string) => {
      const number = Number(text);
      if (!text.trim()) onSet(undefined);
      else if (Number.isFinite(number)) onSet(type === "integer" ? Math.round(number) : number);
    };
    return (
      <Row control={control} end={reset}>
        <input type="number" className="model-control-field" aria-label={title} placeholder="Any" min={minimum} max={maximum} step={step} value={now ?? ""} onChange={({ target }) => read(target.value)} />
      </Row>
    );
  }
  // Steps count from nothing and not from the smallest one, and a decimal one leaves a trace that nobody meant.
  const tidy = (number: number) => Math.min(maximum, Math.max(minimum, Number((Math.round(number / step) * step).toFixed(6))));
  return (
    <Row control={control} end={<><span className="data">{now ?? "Any"}</span>{reset}</>}>
      <Slider label={title} min={minimum} max={maximum} step={step} value={now ?? tidy((minimum + maximum) / 2)} format={(number) => (now === undefined ? "Any" : String(number))} onChange={(number) => onSet(tidy(number))} />
    </Row>
  );
}

type WordsProps = { control: Extract<Control, { type: "string" | "array" }>; value: string; onSet: (words: string) => void };

function Words({ control, value, onSet }: WordsProps) {
  // What he types stays as he types it, also a comma that nothing follows yet.
  const [typed, setTyped] = useState(value);
  const limit = control.type === "string" ? control.maxLength : undefined;
  const props = {
    className: "model-control-field", "aria-label": control.title, value: typed, maxLength: limit,
    onChange: ({ target }: { target: { value: string } }) => {
      setTyped(target.value);
      onSet(target.value);
    },
  };
  return <Row control={control}>{control.type === "string" && control.format === "multiline" ? <textarea rows={2} {...props} /> : <input type="text" {...props} />}</Row>;
}

type ChoicesProps = { control: Control; all: readonly string[]; most: number; chosen: readonly string[]; onChoose: (chosen: string[]) => void };

/** One of a few words, or several. Pressed again, a word goes away. */
function Choices({ control, all, most, chosen, onChoose }: ChoicesProps) {
  const id = useId();
  const press = (one: string) => {
    if (chosen.includes(one)) onChoose(chosen.filter((each) => each !== one));
    else onChoose([...(most === 1 ? [] : chosen), one]);
  };
  return (
    <Row control={control} id={id}>
      <div className="model-choices" role="group" aria-labelledby={id}>
        {all.map((one) => (
          <BareButton key={one} type="button" aria-pressed={chosen.includes(one)} disabled={most > 1 && chosen.length >= most && !chosen.includes(one)} onClick={() => press(one)}>
            {one}
          </BareButton>
        ))}
      </div>
    </Row>
  );
}

/** The recording whose voice is copied. Nothing is asked for before he says that the person in it agreed, and nobody says that for him. */
function Reference({ control, setting, onChange, projectId }: { control: Control; setting: Setting; onChange: (setting: Setting) => void; projectId: string | null }) {
  const [isOpen, setOpen] = useState(false);
  const anchor = useRef<HTMLButtonElement>(null);
  const store = useStore();
  const id = setting.values[REFERENCE];
  const recording = useEntity("asset", typeof id === "string" ? id : undefined);
  const name = recording ? bareName(recording.data.name) : "a file that is gone";
  return (
    <Row control={control} end={id !== undefined && <IconButton label={`Take ${name} off`} icon={<X />} onClick={() => onChange(setValue(setting, REFERENCE, undefined))} />}>
      <Button ref={anchor} look="quiet" aria-haspopup="dialog" onClick={() => setOpen(true)}>
        {id === undefined ? "Pick a recording" : name}
      </Button>
      <Picker
        anchor={anchor}
        open={isOpen}
        onClose={() => setOpen(false)}
        label="Pick a recording"
        kinds={["asset"]}
        media="audio"
        accepts={(asset) => canLend(store, asset, projectId)}
        projectId={projectId}
        chosen={typeof id === "string" ? [id] : []}
        onPick={({ ids: [picked] }) => {
          setOpen(false);
          if (picked) onChange(setValue(setting, REFERENCE, picked));
        }}
      />
      {id !== undefined && (
        <label className="model-control-check">
          <input type="checkbox" checked={setting.hasConsent} onChange={({ target }) => onChange({ ...setting, hasConsent: target.checked })} {...does("Says that the person in the recording agreed to have their voice copied", { isFinal: true })} />
          <span>The person in this recording agreed that I copy their voice.</span>
        </label>
      )}
    </Row>
  );
}
