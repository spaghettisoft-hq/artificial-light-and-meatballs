import { type ComponentType, Fragment, type ReactNode, useId, useState } from "react";
import { Mascot } from "../art/Splicey";
import { sizeText } from "../media/formats";
import { TALK_KEYS } from "../memo";
import { canonicalId } from "../protocol/providers";
import { useSelect, useStore } from "../store";
import { themes, type ThemeId } from "../theme/theme";
import { BareButton, Button } from "../ui/Button";
import { AudioLines, Bug, ChevronDown, Download, Film, Image, Keyboard, Mic, Palette, PencilLine, RefreshCw, Scissors } from "../ui/icons";
import { does } from "../ui/is";
import { Status, Switch, useNow } from "./bits";
import { actingEditorOf, drawerOf, filmerOf, type Item, modelsOf, type Now, seatsOf } from "./catalog";
import { choose, chooseTheme, turnHim } from "./change";
import { Mark } from "./Mark";
import { DictationPicker, PICKERS } from "./Pickers";
import { About, Models, Recommended, Skip, sumOf, ToolNow } from "./Tools";
import { channelName, Updates } from "./Updates";
import { nameOf, vendorLabel } from "./who";
import { COUNTS } from "./words";

type Row = {
  icon: ComponentType | null;
  /** What it is set to, beside its name. */
  value: (now: Now) => ReactNode;
  body: (() => ReactNode) | null;
  /** Turned on and off where it stands, without opening. */
  isSwitch?: true;
};

const who = (id: string, name = nameOf(id)) => (
  <span className="row-who" key={id}>
    <Mark id={id} name={name} size={17} />
    {name}
  </span>
);

const NONE = <span className="row-none">None</span>;

const ROWS: Readonly<Record<string, Row>> = {
  writers: { icon: PencilLine, value: (now) => (seatsOf(now).length > 0 ? seatsOf(now).map((vendor) => who(canonicalId(vendor), vendorLabel(vendor))) : NONE), body: PICKERS.writers?.body ?? null },
  editor: { icon: Scissors, value: (now) => { const editor = actingEditorOf(now); return editor ? who(canonicalId(editor), vendorLabel(editor)) : NONE; }, body: PICKERS.editor?.body ?? null },
  images: { icon: Image, value: (now) => { const drawer = drawerOf(now); return drawer ? <>{who(drawer)}<span className="row-also">{COUNTS[now.settings.drawingsAtOnce - 1]} at a time</span></> : NONE; }, body: PICKERS.images?.body ?? null },
  voices: { icon: AudioLines, value: (now) => modelValue(now, "tts"), body: PICKERS.voices?.body ?? null },
  video: { icon: Film, value: (now) => { const filmer = filmerOf(now); return filmer ? who(filmer) : NONE; }, body: PICKERS.video?.body ?? null },
  talk: { icon: Keyboard, value: (now) => <kbd className="row-key">{TALK_KEYS.find(({ value }) => value === now.settings.talkKey)?.label ?? now.settings.talkKey}</kbd>, body: () => <TalkKeys /> },
  dictation: { icon: Mic, value: (now) => modelValue(now, "stt"), body: () => <DictationPicker /> },
  splicey: { icon: null, value: () => null, body: null, isSwitch: true },
  look: { icon: Palette, value: (now) => themes.find(({ id }) => id === now.theme)?.label ?? now.theme, body: () => <Looks /> },
  downloads: { icon: Download, value: (now) => { const size = now.tools ? sumOf(now.tools.entries.filter(({ installed }) => installed)) : 0; return size > 0 ? <span className="data">{sizeText(size)}</span> : <span className="row-none">Nothing yet</span>; }, body: () => <Downloads /> },
  updates: { icon: RefreshCw, value: (now) => channelName(now.settings.updateChannel), body: () => <UpdatesBody /> },
  diagnostics: { icon: Bug, value: () => null, body: () => <Diagnostics /> },
};

function modelValue(now: Now, kind: "tts" | "stt"): ReactNode {
  if (!now.tools) return kind === "tts" ? "ALM’s own voices" : null;
  const { chosen, isNone } = modelsOf(now.tools, kind);
  return isNone || !chosen ? <span className="row-none">Off</span> : who(chosen.id, chosen.name);
}

type RowProps = { item: Item; isOpen: boolean; onOpen: () => void };

/** One setting: its name, what it does or what is wrong, and what it is set to. It opens where it stands. */
export function SettingRow({ item, isOpen, onOpen }: RowProps) {
  const now = useNow();
  const id = useId();
  const row = ROWS[item.id];
  if (!row) return null;
  const trouble = item.trouble(now);
  const Icon = row.icon;
  const icon = Icon ? <Icon /> : <Mascot mood={now.isSpliceyOn ? "listening" : "thinking"} size={30} />;
  const words = (
    <>
      <span className="row-icon" aria-hidden="true">
        {icon}
      </span>
      <span className="row-words" id={`${id}words`}>
        <strong>{item.name}</strong>
        {trouble ? <Status state={{ tone: "attention", words: trouble }} /> : <span>{item.id === "splicey" ? (now.isSpliceyOn ? "Shows on every page of this device. Hold the talk key and ask him" : "Hidden on this device. Dictation still works") : item.about}</span>}
      </span>
    </>
  );
  if (row.isSwitch) {
    return (
      <div className="row">
        <div className="row-head">
          <div className="row-button" id={id}>
            {words}
          </div>
          <Switch label="Splicey" isOn={now.isSpliceyOn} onTurn={turnHim} />
        </div>
      </div>
    );
  }
  return (
    <div className="row" data-open={isOpen ? "" : undefined}>
      <div className="row-head">
        <BareButton type="button" className="row-button" id={id} aria-label={item.name} aria-describedby={`${id}words ${id}value`} aria-expanded={isOpen} aria-controls={`${id}body`} onClick={onOpen}>
          {words}
          <span className="row-value" id={`${id}value`}>
            {row.value(now)}
          </span>
          <ChevronDown className="row-chevron" aria-hidden="true" />
        </BareButton>
      </div>
      {isOpen && row.body && (
        <section className="row-body" id={`${id}body`} aria-label={item.name}>
          {row.body()}
        </section>
      )}
    </div>
  );
}

function TalkKeys() {
  const store = useStore();
  const now = useNow();
  const group = useId();
  return (
    <div className="pick-body">
      <p className="settings-calm">Hold it to talk. Tap it twice and it stays on, and tap once to stop.</p>
      <div className="keys" role="radiogroup" aria-label="Talk key">
        {TALK_KEYS.map(({ value, label }) => (
          <label key={value} className="key" data-on={value === now.settings.talkKey ? "" : undefined}>
            <input type="radio" name={group} aria-label={label} checked={value === now.settings.talkKey} onChange={() => choose(store, { talkKey: value }, `Talk key: ${label}.`)} />
            <span aria-hidden="true">{label}</span>
          </label>
        ))}
      </div>
    </div>
  );
}

function Looks() {
  const now = useNow();
  const group = useId();
  return (
    <div className="pick-body">
      <div className="looks" role="radiogroup" aria-label="Appearance">
        {themes.map(({ id, label }) => (
          <label key={id} className="look" data-on={id === now.theme ? "" : undefined}>
            <input type="radio" name={group} aria-label={label} checked={id === now.theme} onChange={() => chooseTheme(id as ThemeId)} />
            <span className="look-swatch" style={{ "--swatch": `var(--alm-swatch-${id})` }} aria-hidden="true" />
            <strong aria-hidden="true">
              {label}
              {id === "studio-dark" && <em className="settings-tag">Default</em>}
            </strong>
          </label>
        ))}
      </div>
      <p className="settings-calm">On this device only. Pictures and film always play on black.</p>
    </div>
  );
}

function Downloads() {
  const tools = useSelect((store) => store.tools.now);
  if (!tools) return <p className="settings-calm">This studio has nothing to download yet.</p>;
  const order = ["tool", "phonemes", "tts", "stt"] as const;
  return (
    <div className="pick-body downloads">
      <p className="settings-calm">Free models and tools that run on this computer. ALM downloads only what you ask for.</p>
      <div className="downloads-quick">
        <Recommended state={tools} />
        <Skip state={tools} />
      </div>
      <ul className="downloads-list">
        {order.map((kind) => (
          <Fragment key={kind}>
            {tools.entries
              .filter((entry) => entry.kind === kind)
              .map((entry) => (
                <li key={entry.id} className="download">
                  <Mark id={entry.id} name={entry.name} size={20} isDim={!entry.installed} />
                  <About entry={entry} name={<strong>{entry.name}</strong>} needs={tools.entries.filter(({ id }) => entry.requires.includes(id))} />
                  <ToolNow entry={entry} />
                </li>
              ))}
          </Fragment>
        ))}
      </ul>
      <p className="settings-calm">What makes music, sounds and moving lips is large, and some of it needs a pack that ALM doesn’t bring along. A model of your own goes into <span className="data">custom-models.json</span>, in the tools folder.</p>
      <div className="credits">
        <Models state={tools} kind="music" title="Music" none="Films get only the music you bring." empty="No model for music runs on this computer." />
        <Models state={tools} kind="sfx_text" title="Sound Effects" none="Films get only the sounds you bring." empty="No model for sounds runs on this computer." />
        {tools.entries.some(({ kind }) => kind === "sfx_video") && <Models state={tools} kind="sfx_video" title="Sound for a Clip" none="Clips keep the sound they have." />}
        <Models state={tools} kind="lipsync" title="Lip-Sync" none="Lips stay as they were filmed." empty="No model that moves lips runs on this computer. The ones there are need a graphics card by NVIDIA." />
      </div>
    </div>
  );
}

function UpdatesBody() {
  const store = useStore();
  const now = useNow();
  return <Updates channel={now.settings.updateChannel} onChange={(updateChannel) => choose(store, { updateChannel }, `Updates: ${channelName(updateChannel)}.`)} />;
}

/** A file about how ALM is doing, for a bug report. Only the director's own finger makes one, because it is there to be passed on. */
function Diagnostics() {
  const [state, setState] = useState<"idle" | "busy" | "failed">("idle");
  const save = async (): Promise<void> => {
    setState("busy");
    try {
      await saveDiagnostics();
      setState("idle");
    } catch {
      setState("failed");
    }
  };
  return (
    <div className="pick-body">
      <p className="settings-calm">A ZIP to attach to a bug report. It says how ALM is doing, and has none of your films, keys or names in it. Have a look inside before you share it.</p>
      <div>
        <Button disabled={state === "busy"} onClick={() => void save()} {...does("Saves a file about how ALM is doing, for the director to attach to a bug report", { isFinal: true })}>
          Export diagnostics…
        </Button>
      </div>
      {state === "failed" && <p role="alert">That didn’t work. Try it again, or choose Export Diagnostics in the Help menu of the app. That one works without the studio.</p>}
    </div>
  );
}

async function saveDiagnostics(): Promise<void> {
  const response = await fetch("/api/diagnostics", { method: "POST", headers: { "X-ALM": "1" } });
  if (!response.ok) throw new Error(`The studio answered ${response.status}.`);
  const name = /filename="([^"]+)"/.exec(response.headers.get("Content-Disposition") ?? "")?.[1];
  const address = URL.createObjectURL(await response.blob());
  const link = document.createElement("a");
  link.href = address;
  link.download = name ?? "alm-diagnostics.zip";
  link.click();
  // The browser reads it after this, and nothing says when it is done.
  setTimeout(() => URL.revokeObjectURL(address), 60_000);
}
