import { useEffect, useId, useRef, useState } from "react";
import { Picker } from "../../library/Picker";
import { posterOf } from "../../media";
import type { EntityOf } from "../../protocol";
import { useEntity } from "../../store";
import { Button, IconButton, Slider } from "../../ui";
import { BareButton } from "../../ui/Button";
import { X } from "../../ui/icons";
import { does } from "../../ui/is";
import { checkWgsl, FX_FIELDS, MOST_BYTES, MOST_NUMBERS, RESERVED, type ShaderProblem } from "./check-wgsl";
import { cornersAt, type Draft, EFFECTS, type EffectType, ORDER, type Setting, settingOf, type SettingOf, toggled, turned, withPin } from "./fix";
import type { FxPin } from "../../protocol";

type EffectsProps = {
  draft: Draft;
  projectId: string;
  frame: number;
  /** Other takes of the same shot, for a part of one of them. */
  takes: readonly EntityOf<"take">[];
  /** The one whose place on the picture he sees. */
  open: EffectType | undefined;
  onOpen: (type: EffectType | undefined) => void;
  onFrame: (frame: number) => void;
  onChange: (draft: Draft) => void;
};

/** Everything he can turn on, and what is on, each with what it can be turned to. */
export function Effects({ draft, projectId, frame, takes, open, onOpen, onFrame, onChange }: EffectsProps) {
  const offered = ORDER.filter((type) => type !== "blend" || takes.length > 0);
  return (
    <>
      <div className="fx-choice" role="group" aria-label="Effects">
        {offered.map((type) => {
          const isOn = settingOf(draft, type) !== undefined;
          return (
            <BareButton key={type} type="button" aria-pressed={isOn} data-tip={EFFECTS[type].does} onClick={() => { onChange(toggled(draft, type)); onOpen(isOn ? undefined : type); }}>
              {EFFECTS[type].name}
            </BareButton>
          );
        })}
      </div>
      {draft.settings.map((setting) => (
        <section key={setting.type} className="fx-effect" aria-label={EFFECTS[setting.type].name} data-open={open === setting.type ? "" : undefined} onFocus={() => onOpen(setting.type)} onPointerDown={() => onOpen(setting.type)}>
          <header>
            <h3>{EFFECTS[setting.type].name}</h3>
            <IconButton label={`Take ${EFFECTS[setting.type].name.toLowerCase()} off`} icon={<X />} onClick={() => onChange(toggled(draft, setting.type))} />
          </header>
          {setting.type === "blend" && <TakeChoice setting={setting} takes={takes} onPick={(over) => onChange(turned(draft, "blend", { over }))} />}
          {setting.type === "logoRepair" && <Logo setting={setting} projectId={projectId} frame={frame} onFrame={onFrame} onChange={(more) => onChange(turned(draft, "logoRepair", more))} />}
          {setting.type === "wgsl" && <Shader setting={setting} onChange={(more) => onChange(turned(draft, "wgsl", more))} />}
          <Knobs setting={setting} onChange={(more) => onChange(turned(draft, setting.type, more))} />
          {"region" in setting && setting.region && <p className="fx-hint">Drag its two corners on the picture to say where it is.</p>}
        </section>
      ))}
    </>
  );
}

function Knobs({ setting, onChange }: { setting: Setting; onChange: (more: Record<string, unknown>) => void }) {
  const { knobs, colors = [] } = EFFECTS[setting.type];
  const values = setting as unknown as Readonly<Record<string, unknown>>;
  return (
    <>
      {colors.map(({ key, label }) => (
        <label key={key} className="fx-row">
          <span>{label}</span>
          <ColorField value={String(values[key])} onPick={(value) => onChange({ [key]: value })} />
          <span className="data">{String(values[key])}</span>
        </label>
      ))}
      {knobs.map(({ key, label, min, max, step, says }) => {
        const value = Number(values[key] ?? 0);
        return (
          <div key={key} className="fx-row">
            <span aria-hidden="true">{label}</span>
            <Slider label={label} value={value} min={min} max={max} step={step} format={says} onChange={(next) => onChange({ [key]: next })} />
            <span className="data">{says(value)}</span>
          </div>
        );
      })}
    </>
  );
}

/** React reports every shade on the way to the one he wants, and so does this. The preview follows it. */
function ColorField({ value, onPick }: { value: string; onPick: (value: string) => void }) {
  return <input type="color" value={value} onChange={(event) => onPick(event.target.value)} />;
}

function TakeChoice({ setting, takes, onPick }: { setting: SettingOf<"blend">; takes: readonly EntityOf<"take">[]; onPick: (assetId: string) => void }) {
  return (
    <div className="fx-choice" role="group" aria-label="The other take">
      {takes.map(({ id, data }) => (
        <BareButton key={id} type="button" aria-pressed={data.assetId === setting.over} onClick={() => data.assetId && onPick(data.assetId)}>
          Take {data.number}
        </BareButton>
      ))}
    </div>
  );
}

type LogoProps = { setting: SettingOf<"logoRepair">; projectId: string; frame: number; onFrame: (frame: number) => void; onChange: (more: Partial<SettingOf<"logoRepair">>) => void };

/** Where a new pin starts, until he drags its corners. */
export const START_PIN: FxPin["corners"] = [[0.35, 0.35], [0.65, 0.35], [0.65, 0.65], [0.35, 0.65]];

function Logo({ setting: { assetId, pins, occlusion }, projectId, frame, onFrame, onChange }: LogoProps) {
  const anchor = useRef<HTMLButtonElement>(null);
  const [isPicking, setPicking] = useState(false);
  const art = useEntity("asset", assetId || undefined)?.data;
  const poster = art && posterOf(art);
  const isPinned = pins.some((pin) => pin.frame === frame);
  return (
    <>
      <div className="fx-art">
        {poster && <img src={poster} alt="" draggable={false} />}
        <Button ref={anchor} look="quiet" aria-haspopup="dialog" onClick={() => setPicking(true)}>{art ? "Another picture" : "Choose the picture"}</Button>
      </div>
      <Picker anchor={anchor} open={isPicking} onClose={() => setPicking(false)} label="The picture that goes on" kinds={["asset"]} media="image" projectId={projectId} onPick={({ ids: [id] }) => { setPicking(false); if (id) onChange({ assetId: id }); }} />
      <p className="fx-hint">Put the four corners around the old one on the picture, a little outside of its words, in a frame with nothing in front of it. ALM follows it from there, and one pin is often enough.</p>
      <div className="fx-pins">
        <Button look="quiet" disabled={isPinned} onClick={() => onChange({ pins: withPin(pins, { frame, corners: cornersAt(pins, frame) ?? START_PIN }) })}>
          {isPinned ? `Pinned in frame ${frame + 1}` : `Pin it in frame ${frame + 1}`}
        </Button>
        {pins.length > 0 && (
          <ul aria-label="Pins">
            {pins.map((pin) => (
              <li key={pin.frame}>
                <BareButton type="button" className="data" aria-pressed={pin.frame === frame} aria-label={`Go to the pin in frame ${pin.frame + 1}`} onClick={() => onFrame(pin.frame)}>{pin.frame + 1}</BareButton>
                <IconButton label={`Take the pin off frame ${pin.frame + 1}`} icon={<X />} onClick={() => onChange({ pins: pins.filter((one) => one !== pin) })} />
              </li>
            ))}
          </ul>
        )}
      </div>
      <label className="fx-check">
        <input type="checkbox" checked={occlusion !== false} onChange={(event) => onChange({ occlusion: event.target.checked })} />
        What passes in front of it stays in front
      </label>
    </>
  );
}

function Shader({ setting: { source, uniforms = {} }, onChange }: { setting: SettingOf<"wgsl">; onChange: (more: Partial<SettingOf<"wgsl">>) => void }) {
  const id = useId();
  const problems = useProblems(source, uniforms);
  const size = new TextEncoder().encode(source).length;
  const [name, setName] = useState("");
  const isTaken = Object.hasOwn(FX_FIELDS, name) || RESERVED.includes(name);
  const isFull = Object.keys(uniforms).length >= MOST_NUMBERS;
  const isName = /^[a-zA-Z][a-zA-Z0-9_]{0,39}$/.test(name) && !Object.hasOwn(uniforms, name) && !isTaken && !isFull;
  return (
    <>
      <textarea
        className="fx-code data" aria-label="The shader, in WGSL" aria-describedby={id} aria-invalid={problems.length > 0} spellCheck={false} autoCapitalize="off" autoCorrect="off" rows={12} value={source}
        onChange={(event) => onChange({ source: event.target.value })}
      />
      <div id={id} role="status" className="fx-problems">
        {size > MOST_BYTES ? (
          <p>This is {Math.ceil(size / 1024)} KB, and 64 KB fit.</p>
        ) : problems.length === 0 ? (
          <p>Nothing is wrong with it. You see what it does once it is on the clip.</p>
        ) : (
          <ul>
            {problems.slice(0, 5).map(({ line, message }) => (
              <li key={`${line}/${message}`}><span className="data">{line}</span> {message}</li>
            ))}
          </ul>
        )}
      </div>
      {Object.entries(uniforms).map(([key, value]) => (
        <label key={key} className="fx-row">
          <span className="data">{key}</span>
          <input type="number" step="any" value={value} onChange={(event) => Number.isFinite(event.target.valueAsNumber) && onChange({ uniforms: { ...uniforms, [key]: event.target.valueAsNumber } })} />
          <IconButton label={`Take ${key} away`} icon={<X />} onClick={() => onChange({ uniforms: Object.fromEntries(Object.entries(uniforms).filter(([one]) => one !== key)) })} />
        </label>
      ))}
      <form className="fx-row" onSubmit={(event) => { event.preventDefault(); if (isName) { onChange({ uniforms: { ...uniforms, [name]: 1 } }); setName(""); } }}>
        <input type="text" className="data" aria-label="A new number for the shader" placeholder="name" value={name} onChange={(event) => setName(event.target.value)} />
        <Button type="submit" look="quiet" disabled={!isName} {...does("Gives the shader one more number, which it reads as a field of `fx` with this name")}>Add a number</Button>
      </form>
      {(isTaken || isFull) && <p className="fx-hint" role="status">{isFull ? `A shader gets up to ${MOST_NUMBERS} numbers.` : `ALM uses the name ${name} itself. Choose another one.`}</p>}
    </>
  );
}

type Compiler = { createShaderModule: (what: { code: string }) => { getCompilationInfo: () => Promise<{ messages: readonly { type: string; lineNum: number; message: string }[] }> }; pushErrorScope: (what: "validation") => void; popErrorScope: () => Promise<unknown> };
let compiler: Promise<Compiler | undefined> | undefined;

/** The browser's own compiler for shaders, where it has one. It compiles, and never runs anything. */
function compilerHere(): Promise<Compiler | undefined> {
  compiler ??= (async () => {
    const { gpu } = navigator as { gpu?: { requestAdapter: () => Promise<{ requestDevice: () => Promise<Compiler> } | null> } };
    return (await gpu?.requestAdapter())?.requestDevice();
  })().catch(() => undefined);
  return compiler;
}

/** What is wrong with a shader while he writes it: by ALM's rules at once, and a moment later by a real compiler. */
function useProblems(source: string, uniforms: Readonly<Record<string, number>>): ShaderProblem[] {
  const problems = source.trim() === "" ? [{ line: 1, message: "There is nothing in it yet." }] : checkWgsl(source, uniforms);
  const isRight = problems.length === 0;
  const [compiled, setCompiled] = useState<{ source: string; problems: ShaderProblem[] }>();
  useEffect(() => {
    if (!isRight) return undefined;
    let isOver = false;
    const timer = setTimeout(async () => {
      const here = await compilerHere();
      if (!here || isOver) return;
      here.pushErrorScope("validation");
      const { messages } = await here.createShaderModule({ code: source }).getCompilationInfo();
      await here.popErrorScope();
      if (!isOver) setCompiled({ source, problems: messages.filter(({ type }) => type === "error").map(({ lineNum, message }) => ({ line: lineNum, message: message.split("\n")[0] ?? message })) });
    }, 250);
    return () => {
      isOver = true;
      clearTimeout(timer);
    };
  }, [source, isRight]);
  return isRight && compiled?.source === source ? compiled.problems : problems;
}
