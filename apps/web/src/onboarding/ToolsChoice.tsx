import { Fragment, useState } from "react";
import { sizeText } from "../media/formats";
import type { ToolsState } from "../protocol/tools";
import { useStore } from "../store";
import { Button } from "../ui";
import { does } from "../ui/is";

/** What goes on this computer is the director's alone to say, as in Settings. */
export const only = (what: string) => does(what, { isFinal: true });

/** The one question about this computer. Nothing waits for the answer, and Settings has the same one with more to choose from. */
export function ToolsChoice({ state }: { state: ToolsState }) {
  const { tools } = useStore();
  const { entries, wanted } = state;
  const [isWithEar, setWithEar] = useState(false);
  const ear = entries.find(({ kind, recommended }) => kind === "stt" && recommended);
  const picked = entries.filter(({ recommended, kind }) => recommended && (kind !== "stt" || isWithEar));
  const all = entries.filter((entry) => picked.includes(entry) || picked.some(({ requires }) => requires.includes(entry.id)));
  const bytes = all.reduce((sum, { installed, sizeBytes }) => sum + (installed ? 0 : sizeBytes), 0);
  const accept = async (): Promise<void> => {
    const isChosen = await tools.choose(isWithEar ? { preset: "recommended" } : { tts: "recommended", stt: "none" });
    if (isChosen) await tools.install({ preset: "recommended", includeDictation: isWithEar });
  };
  const skip = async (): Promise<void> => {
    if (!(await tools.choose({ preset: "skip" }))) return;
    // A model that is still on its way would come for nothing.
    for (const { id, kind } of entries) if (kind !== "tool" && wanted.includes(id)) await tools.cancel(id);
  };
  return (
    <>
      <p>
        Meanwhile ALM can fetch what gives your film a rough voice and a finished file:{" "}
        {all.map(({ id, name, license, installed }, index) => (
          <Fragment key={id}>
            {index > 0 && ", "}
            {name} ({installed ? "here already" : license.name})
          </Fragment>
        ))}
        . {bytes > 0 && `${sizeText(bytes)} in all, and you just go on.`}
      </p>
      {ear && (
        <label className="tools-ear">
          <input type="checkbox" checked={isWithEar} onChange={({ target }) => setWithEar(target.checked)} {...only(`Says whether ${ear.name} dictation comes with the recommended models`)} />
          <span>
            Also {ear.name} dictation, {sizeText(ear.sizeBytes)}, {ear.license.name}
          </span>
        </label>
      )}
      <div className="welcome-ways">
        <Button onClick={() => void accept()} {...only("Chooses the recommended models, and downloads what is missing")}>
          Accept Recommended Defaults
        </Button>
        <Button look="quiet" onClick={() => void skip()} {...only("Turns local voices and dictation off, and stops their downloads")}>
          Skip local models
        </Button>
      </div>
    </>
  );
}
