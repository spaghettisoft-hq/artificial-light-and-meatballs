import { OUTRO } from "../film";
import type { FilmPlayer } from "../player";
import type { EntityOf } from "../protocol";
import { useSelect } from "../store";
import { KeyHint, Timecode } from "../ui";
import { BareButton } from "../ui/Button";
import { CutMenu } from "./CutBar";
import type { Versus } from "./use-versus";

type ChangesProps = {
  cuts: readonly EntityOf<"cut">[];
  versus: Versus | null;
  beforeId: string | undefined;
  onBefore: (cutId: string | undefined) => void;
  player: FilmPlayer;
};

const WORDS = { changed: "Changed", added: "New", removed: "Cut", same: "" } as const;

/** What the cut on the stage is held up against, and every scene that differs. */
export function Changes({ cuts, versus, beforeId, onBefore, player }: ChangesProps) {
  const differs = versus?.changes.filter(({ change }) => change !== "same") ?? [];
  const titles = useSelect((store) => differs.map(({ sceneId }) => store.get("scene", sceneId)?.data.title ?? (sceneId === OUTRO ? "Outro" : "")));
  return (
    <div className="changes">
      <div className="changes-pair">
        <span>against</span>
        <CutMenu label="Compare with" cuts={cuts} cutId={beforeId} onCut={onBefore} />
      </div>
      {!versus && <p className="changes-none">Pick two different cuts.</p>}
      {versus && differs.length === 0 && <p className="changes-none">Every scene is the same.</p>}
      {versus && differs.length > 0 && (
        <>
          <ol>
            {differs.map(({ sceneId, change, after, before }, index) => (
              <li key={sceneId}>
                <BareButton type="button" disabled={!after} onClick={() => after && player.seek(after.at)}>
                  <Timecode frame={(after ?? before)?.at ?? 0} fps={versus.after.fps} />
                  <span>{titles[index] || "Untitled scene"}</span>
                  <span>{WORDS[change]}</span>
                </BareButton>
              </li>
            ))}
          </ol>
          <p className="changes-keys">
            <KeyHint keys="[" />
            <KeyHint keys="]" /> jump between them
          </p>
        </>
      )}
    </div>
  );
}
