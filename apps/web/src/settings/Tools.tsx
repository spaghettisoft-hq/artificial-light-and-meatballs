import { type ReactNode, useId, useState } from "react";
import { sizeText } from "../media/formats";
import { isDefault, type ToolEntry, type ToolSelection, type ToolsState } from "../protocol/tools";
import { useSelect, useStore } from "../store";
import { Button } from "../ui/Button";
import { does } from "../ui/is";

/** What goes on this computer is the director's alone to say, so Splicey presses and changes nothing here. */
const only = (what: string) => does(what, { isFinal: true });

/** The programs and models on the studio's computer: what is chosen, what is here, and what each would bring along. */
export function Tools() {
  const state = useSelect((store) => store.tools.now);
  const id = useId();
  // An older studio has none to choose from.
  if (!state) return null;
  const needed = state.entries.filter(({ kind }) => kind === "tool" || kind === "phonemes");
  return (
    <section className="tools" aria-labelledby={id}>
      <h2 id={id}>On this computer</h2>
      <p className="settings-line">Rough voices and dictation can work right here, for free. ALM downloads only what you ask for.</p>
      <div className="tools-quick">
        <Recommended state={state} />
        <Skip state={state} />
      </div>
      <h3>Choose Models</h3>
      <p className="settings-line">All of these work right here, for free. What makes music, sounds and moving lips is large, and some of it needs a pack that ALM doesn’t bring along. A model of your own goes into <span className="data">custom-models.json</span>, in the tools folder.</p>
      <div className="credits">
        <Models state={state} kind="tts" title="Voice" none="Rough cuts play without a voice." />
        <Models state={state} kind="stt" title="Dictation" none="You type, because nothing here can write down what you say." />
        <Models state={state} kind="music" title="Music" none="Films get only the music you bring." empty="No model for music runs on this computer." />
        <Models state={state} kind="sfx_text" title="Sound Effects" none="Films get only the sounds you bring." empty="No model for sounds runs on this computer." />
        {state.entries.some(({ kind }) => kind === "sfx_video") && <Models state={state} kind="sfx_video" title="Sound for a Clip" none="Clips keep the sound they have." />}
        <Models state={state} kind="lipsync" title="Lip-Sync" none="Lips stay as they were filmed." empty="No model that moves lips runs on this computer. The ones there are need a graphics card by NVIDIA." />
        <Group title="Also needed">
          {needed.map((entry) => (
            <li key={entry.id} className="tool">
              <About entry={entry} name={<strong>{entry.name}</strong>} />
              <Now entry={entry} />
            </li>
          ))}
        </Group>
      </div>
    </section>
  );
}

/** The fast way for nearly everybody. Dictation is large, so it comes only when they ask for it too. */
function Recommended({ state }: { state: ToolsState }) {
  const { tools } = useStore();
  const { entries, selection, decided } = state;
  const ear = entries.find(({ kind, recommended }) => kind === "stt" && recommended);
  const [wish, setWish] = useState<boolean>();
  // Without a word from them it stays as it is.
  const isWithEar = wish ?? (ear !== undefined && ear.status !== "idle" && ear.status !== "error");
  const picked = entries.filter((entry) => isDefault(entry, isWithEar));
  const all = entries.filter((entry) => picked.includes(entry) || picked.some(({ requires }) => requires.includes(entry.id)));
  const missing = all.filter(({ installed }) => !installed);
  const accept = async (): Promise<void> => {
    // Another model that they chose to listen with is theirs to keep.
    const hasOwnEar = selection.stt !== "recommended" && selection.stt !== "none" && selection.stt !== ear?.id;
    const isChosen = await tools.choose(isWithEar ? { preset: "recommended" } : { tts: "recommended", ...(!hasOwnEar && { stt: "none" }) });
    if (isChosen) await tools.install({ preset: "recommended", includeDictation: isWithEar });
  };
  return (
    <div>
      <Button look={decided ? "plain" : "primary"} onClick={() => void accept()} {...only("Chooses the recommended models, and downloads what is missing")}>
        Accept Recommended Defaults
      </Button>
      <ul>
        {all.map((entry) => (
          <li key={entry.id}>
            {entry.name}, {sizeText(entry.sizeBytes)}, <License entry={entry} />
          </li>
        ))}
      </ul>
      {ear && (
        <label className="tools-ear">
          <input type="checkbox" checked={isWithEar} onChange={(event) => setWish(event.target.checked)} {...only(`Says whether ${ear.name} dictation comes with the recommended models`)} />
          <span>
            Also {ear.name} dictation, {sizeText(ear.sizeBytes)}, {ear.license.name}
          </span>
        </label>
      )}
      <p>{missing.length > 0 ? `Downloads ${sizeText(sumOf(missing))}.` : "All of it is here already."}</p>
    </div>
  );
}

function Skip({ state: { entries, selection, wanted } }: { state: ToolsState }) {
  const { tools } = useStore();
  const isSkipped = selection.tts === "none" && selection.stt === "none";
  const skip = async (): Promise<void> => {
    if (!(await tools.choose({ preset: "skip" }))) return;
    // A model that is still on its way would come for nothing.
    for (const { id, kind } of entries) if (kind !== "tool" && wanted.includes(id)) await tools.cancel(id);
  };
  return (
    <div>
      <Button aria-pressed={isSkipped} onClick={() => void skip()} {...only("Turns local voices and dictation off, and stops their downloads")}>
        Skip local models
      </Button>
      <p>{isSkipped ? "Skipped. Rough cuts play without a voice, and you type instead of talking." : "Rough cuts play without a voice, and you type instead of talking. You can change your mind here at any time."}</p>
    </div>
  );
}

type ModelsProps = { state: ToolsState; kind: keyof ToolSelection; title: string; none: string; /** For a system that has none. */ empty?: string };

/** The models that do one thing, of which one is chosen. */
function Models({ state: { entries, selection }, kind, title, none, empty }: ModelsProps) {
  const { tools } = useStore();
  const name = useId();
  const models = entries.filter((entry) => entry.kind === kind);
  const chosen = selection[kind] ?? "recommended";
  const isChosen = ({ id, recommended }: ToolEntry): boolean => (chosen === "recommended" ? recommended : chosen === id);
  // Until somebody chooses one there may be none that ALM picks for this computer, and that is nothing they did.
  const isGone = chosen !== "none" && (chosen !== "recommended" || kind === "tts" || kind === "stt") && !models.some(isChosen);
  const choose = (id: string) => void tools.choose({ [kind]: id });
  if (models.length === 0 && empty) {
    return (
      <Group title={title}>
        <li className="tool">
          <div className="tool-about">
            <p>{empty}</p>
          </div>
        </li>
      </Group>
    );
  }
  return (
    <Group title={title} isOne note={isGone ? "The model you chose isn’t on this computer any more. Choose another one." : undefined}>
      {models.map((entry) => (
        <li key={entry.id} className="tool">
          <About
            entry={entry}
            needs={entries.filter(({ id }) => entry.requires.includes(id))}
            name={
              // ALM's own pick follows it through every release.
              <label>
                <input
                  type="radio"
                  name={name}
                  checked={isChosen(entry)}
                  onChange={() => choose(entry.recommended ? "recommended" : entry.id)}
                  {...only(`Chooses ${entry.name} for ${title.toLowerCase()}`)}
                />
                <strong>{entry.name}</strong>
                {entry.recommended && <span className="tool-mark">Recommended</span>}
                {entry.custom && <span className="tool-mark">Added by you</span>}
              </label>
            }
          />
          <Now entry={entry} />
        </li>
      ))}
      <li className="tool">
        <div className="tool-about">
          <label>
            <input type="radio" name={name} checked={chosen === "none"} onChange={() => choose("none")} {...only(`Chooses no local model for ${title.toLowerCase()}`)} />
            <strong>None (Skip local models)</strong>
          </label>
          <p>{none}</p>
        </div>
      </li>
    </Group>
  );
}

type GroupProps = { title: string; isOne?: boolean; note?: string | undefined; children: ReactNode };

export function Group({ title, isOne, note, children }: GroupProps) {
  const id = useId();
  return (
    <section className="credit" role={isOne ? "radiogroup" : "group"} aria-labelledby={id}>
      <h4 id={id}>{title}</h4>
      <div>
        {note && <p className="tool-problem">{note}</p>}
        <ul>{children}</ul>
      </div>
    </section>
  );
}

/** What it is, how large, and on whose terms. */
function About({ entry, name, needs = [] }: { entry: ToolEntry; name: ReactNode; needs?: readonly ToolEntry[] }) {
  const { description, sizeBytes, attribution, source, hardware, fits, missingPack } = entry;
  return (
    <div className="tool-about">
      {name}
      <p>{description}</p>
      <p className="tool-terms">
        {sizeBytes > 0 && <span>{sizeText(sizeBytes)}</span>}
        <Terms entry={entry} />
        {source && (
          <a className="link" href={source} target="_blank" rel="noreferrer" aria-label={`Where ${entry.name} comes from`}>
            Source
          </a>
        )}
        {needs.length > 0 && <span>Brings {needs.map((need) => need.name).join(" and ")} along</span>}
      </p>
      {hardware && !entry.custom && (
        <p className="tool-terms">
          <span>For {hardware.tiers.map(tierWords).join(", or ")}</span>
          {fits === false && <strong className="tool-problem">Too large for this computer</strong>}
        </p>
      )}
      {missingPack && (
        <p className="tool-terms">
          <span>
            Needs a pack that ALM doesn’t bring along or install. Say where yours is in <span className="data">{missingPack}</span>, in the tools folder.
          </span>
        </p>
      )}
      {attribution && <p className="tool-terms">{attribution}</p>}
    </div>
  );
}

/** A model's code is often free while its weights are not, and neither says what its sounds may be used for. So each is said on its own. */
function Terms({ entry }: { entry: ToolEntry }) {
  const { name, codeLicense, weightLicense, outputRights } = entry;
  const link = (what: string, { spdx, url }: { spdx: string; url: string }) => (
    <a className="link" href={url} target="_blank" rel="noreferrer" aria-label={`${licenseName(spdx)}, the license of ${name}’s ${what}`}>
      {licenseName(spdx)}
    </a>
  );
  return (
    <>
      {codeLicense && weightLicense ? (
        <>
          <span>Code {link("code", codeLicense)}</span>
          <span>Model {link("model", weightLicense)}</span>
        </>
      ) : (
        <License entry={entry} />
      )}
      {outputRights && <span data-rights={outputRights}>{SOUNDS[outputRights]}</span>}
    </>
  );
}

const SOUNDS = { cleared: "Cleared for a public film", temp: "Not for a public film", unknown: "Nobody has said whether a public film may use it" } as const;
const licenseName = (spdx: string): string => (spdx === "LicenseRef-System" ? "Comes with the system" : spdx);

/** `apple-silicon-16gb` as somebody would say it. */
function tierWords(tier: string): string {
  const [, chip, size] = /^(apple-silicon|gpu-vram)-(\d+)gb$/.exec(tier) ?? [];
  if (!chip) return "any computer";
  return chip === "apple-silicon" ? `a Mac with Apple silicon and ${size} GB` : `a graphics card by NVIDIA with ${size} GB`;
}

function License({ entry: { name, license } }: { entry: ToolEntry }) {
  if (!license.url) return <span>{license.name === "Unknown" ? "License unknown" : license.name}</span>;
  return (
    <a className="link" href={license.url} target="_blank" rel="noreferrer" aria-label={`${license.name}, the license of ${name}`}>
      {license.name}
    </a>
  );
}

/** How it is with an entry right now, and the one thing to do about it. */
function Now({ entry }: { entry: ToolEntry }) {
  const { tools } = useStore();
  const { id, name, sizeBytes, status } = entry;
  const download = () => void tools.install({ ids: [id] });
  const cancel = (
    <Button look="quiet" aria-label={`Cancel ${name}`} onClick={() => void tools.cancel(id)} {...only(`Stops the download of ${name}`)}>
      Cancel
    </Button>
  );
  if (status === "installed") return <p className="tool-now">{sizeBytes > 0 || entry.custom ? "Installed" : "Ready to use"}</p>;
  if (status === "queued") {
    return (
      <div className="tool-now">
        <p>Waiting</p>
        {cancel}
      </div>
    );
  }
  if (status === "downloading") {
    const { doneBytes = 0, totalBytes } = entry;
    return (
      <div className="tool-now">
        <progress aria-label={`Downloading ${name}`} {...(totalBytes ? { value: doneBytes, max: totalBytes } : {})} />
        <p>{progressWords(doneBytes, totalBytes)}</p>
        {cancel}
      </div>
    );
  }
  return (
    <div className="tool-now">
      {status === "error" && (
        <p className="tool-problem" role="status">
          {entry.error}
        </p>
      )}
      <Button aria-label={`${status === "error" ? "Try again to download" : "Download"} ${name}`} onClick={download} {...only(`Downloads ${name} to this computer`)}>
        {status === "error" ? "Try again" : "Download"}
      </Button>
    </div>
  );
}

/** "120 MB of 333 MB, 36%" */
function progressWords(done: number, total: number | undefined): string {
  if (!total) return done > 0 ? `${sizeText(done)} so far` : "Starting";
  // It is checked and put in its place after the last byte, so it isn't done yet.
  if (done >= total) return `${sizeText(total)}, checking it`;
  return `${sizeText(done)} of ${sizeText(total)}, ${Math.floor((done / total) * 100)}%`;
}

const sumOf = (entries: readonly ToolEntry[]): number => entries.reduce((sum, { sizeBytes }) => sum + sizeBytes, 0);
