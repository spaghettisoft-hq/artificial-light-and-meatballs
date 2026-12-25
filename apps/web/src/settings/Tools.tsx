import { type ReactNode, useId, useState } from "react";
import { sizeText } from "../media/formats";
import type { ToolEntry, ToolsState } from "../protocol/tools";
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
      <div className="credits">
        <Models state={state} kind="tts" title="Voice" none="Rough cuts play without a voice." />
        <Models state={state} kind="stt" title="Dictation" none="You type, because nothing here can write down what you say." />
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
  const picked = entries.filter(({ recommended, kind }) => recommended && (kind !== "stt" || isWithEar));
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

type ModelsProps = { state: ToolsState; kind: "tts" | "stt"; title: string; none: string };

/** The models that do one thing, of which one is chosen. */
function Models({ state: { entries, selection }, kind, title, none }: ModelsProps) {
  const { tools } = useStore();
  const name = useId();
  const models = entries.filter((entry) => entry.kind === kind);
  const chosen = selection[kind];
  const isChosen = ({ id, recommended }: ToolEntry): boolean => (chosen === "recommended" ? recommended : chosen === id);
  const isGone = chosen !== "none" && !models.some(isChosen);
  const choose = (id: string) => void tools.choose({ [kind]: id });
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
  const { description, sizeBytes, attribution, source, outputRights } = entry;
  return (
    <div className="tool-about">
      {name}
      <p>{description}</p>
      <p className="tool-terms">
        {sizeBytes > 0 && <span>{sizeText(sizeBytes)}</span>}
        <License entry={entry} />
        {source && (
          <a className="link" href={source} target="_blank" rel="noreferrer" aria-label={`Where ${entry.name} comes from`}>
            Source
          </a>
        )}
        {needs.length > 0 && <span>Brings {needs.map((need) => need.name).join(" and ")} along</span>}
        {outputRights && outputRights !== "cleared" && <span>Not for a public film</span>}
      </p>
      {attribution && <p className="tool-terms">{attribution}</p>}
    </div>
  );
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
