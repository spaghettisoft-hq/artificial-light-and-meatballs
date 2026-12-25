import { useRef, useState } from "react";
import { Picker } from "../../library/Picker";
import { useDropTarget } from "../../media";
import { usePlayerState } from "../../player";
import type { Mix } from "../../protocol";
import { useCommands } from "../../shell/commands";
import { losesSound, useSelect, useStore } from "../../store";
import { Button, IconButton, KeyHint } from "../../ui";
import { BareButton } from "../../ui/Button";
import { Plus, X } from "../../ui/icons";
import type { Desk } from "../desk";
import { addScore, chooseScore, dropScore } from "../edit/mix";

const group = "Listening";
const WARNINGS = { temp: "Temp music", unknown: "Not cleared", blocked: "Blocked", cleared: null } as const;

type ScoresProps = { desk: Desk; mix: Mix; projectId: string; isLocked: boolean; canChange: boolean };

/** Every score by name. One key puts another one under the scene that is playing, with no gap. */
export function Scores({ desk, mix, projectId, isLocked, canChange }: ScoresProps) {
  const store = useStore();
  const { player } = desk;
  const { scoreId } = usePlayerState(player);
  const last = useRef<string | null>(null);
  const [adding, setAdding] = useState(false);
  const add = useRef<HTMLButtonElement>(null);
  const rights = useSelect((each) => mix.scores.map(({ assetId, rights: claimed }) => each.get("asset", assetId)?.data.rights ?? claimed));

  const play = (id: string | null) => {
    const now = player.getState().scoreId;
    if (now === id) return;
    last.current = now;
    // The sound first. Saving it can come a moment later.
    player.setScore(id);
    if (!isLocked) desk.change(id === null ? "Turn the music off" : `Switch to ${nameOf(mix, id)}`, (edit) => chooseScore(edit, id));
  };
  const back = () => play(last.current ?? (scoreId === null ? (mix.scores[0]?.id ?? null) : (mix.scores.find(({ id }) => id !== scoreId)?.id ?? null)));
  const bring = (assetIds: readonly string[]) => {
    for (const id of assetIds) {
      const asset = store.get("asset", id)?.data;
      if (asset?.media !== "audio" && asset?.media !== "video") continue;
      last.current = player.getState().scoreId;
      desk.change(`Try ${asset.name}`, (edit) => addScore(edit, id, asset));
      const added = desk.edit?.mix.scores.find(({ assetId }) => assetId === id);
      if (added) player.setScore(added.id);
      player.play();
    }
  };
  const { over, target } = useDropTarget(({ files, carried }) => {
    if (carried?.kind === "asset") bring(carried.ids);
    const project = store.get("project", projectId)?.data;
    for (const file of files) void store.uploads.add([file], { projectId, silentOnly: losesSound(file, project), goal: { to: "library" }, onStored: (id) => bring([id]) });
  });
  useCommands([
    ...mix.scores.slice(0, 9).map(({ id, name }, index) => ({ id: `score-${index + 1}`, title: `Play ${name}`, group, keys: String(index + 1), run: () => play(id) })),
    { id: "score-0", title: "No music", group, keys: "0", run: () => play(null) },
    { id: "score-back", title: "Back to the other score", group, keys: "b", words: "a/b compare music", run: back },
  ]);

  const isTrying = isLocked && scoreId !== (mix.activeScoreId ?? null);
  return (
    <section className="scores" data-over={over ? "" : undefined} {...(canChange && target)} aria-label="Music">
      <ul>
        {mix.scores.map(({ id, name }, index) => (
          <li key={id} data-current={id === scoreId ? "" : undefined}>
            <BareButton type="button" aria-pressed={id === scoreId} onClick={() => play(id)}>
              <KeyHint keys={String(index + 1)} />
              <span>{name}</span>
              {WARNINGS[rights[index] ?? "unknown"] && <small>{WARNINGS[rights[index] ?? "unknown"]}</small>}
            </BareButton>
            {canChange && !isLocked && <IconButton label={`Take ${name} off the list`} icon={<X />} onClick={() => desk.change(`Take ${name} off the list`, (edit) => dropScore(edit, id))} />}
          </li>
        ))}
        {mix.scores.length > 0 && (
          <li data-current={scoreId === null ? "" : undefined}>
            <BareButton type="button" aria-pressed={scoreId === null} onClick={() => play(null)}>
              <KeyHint keys="0" />
              <span>No music</span>
            </BareButton>
          </li>
        )}
      </ul>
      {isTrying && (
        <p className="scores-trying">
          Only to hear it. This cut is approved.
          <BareButton type="button" onClick={() => desk.change(`Switch to ${nameOf(mix, scoreId)}`, (edit) => chooseScore(edit, scoreId))}>
            Use it in the next cut
          </BareButton>
        </p>
      )}
      {canChange && (
        <Button ref={add} look="quiet" icon={<Plus />} aria-haspopup="dialog" onClick={() => setAdding(true)}>
          {mix.scores.length > 0 ? "Try another" : "Try a track"}
        </Button>
      )}
      <Picker
        anchor={add}
        open={adding}
        onClose={() => setAdding(false)}
        label="Try a track"
        kinds={["asset"]}
        media="audio"
        projectId={projectId}
        chosen={mix.scores.map(({ assetId }) => assetId)}
        onPick={({ ids }) => {
          setAdding(false);
          bring(ids);
        }}
      />
    </section>
  );
}

const nameOf = (mix: Mix, id: string | null): string => mix.scores.find((score) => score.id === id)?.name ?? "no music";
