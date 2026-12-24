import { useState, useSyncExternalStore } from "react";
import { Slate } from "../art";
import { sceneInMind } from "../film";
import type { FilmPlayer } from "../player";
import { useCommands } from "../shell/commands";
import { useEntity, useStore } from "../store";
import { SegmentedControl } from "../ui";
import { judgeScene, type Verdict as Status } from "./actions";

const VERDICTS: { value: Status; label: string; keys: string; title: string }[] = [
  { value: "approved", label: "Approve", keys: "1", title: "Approve this scene" },
  { value: "revise", label: "Revise", keys: "2", title: "Set this scene to Revise" },
  { value: "open", label: "Open", keys: "3", title: "Set this scene to Open" },
];

const SNAP_MS = 1300;

/** Yes, no or not yet, for the scene on screen. It works while the film plays on. */
export function Verdict({ player }: { player: FilmPlayer }) {
  const store = useStore();
  const span = useSyncExternalStore(player.onFrame, () => sceneNow(player));
  const scene = useEntity("scene", span?.id);
  const [snap, setSnap] = useState<{ sceneId: string; number: number } | null>(null);

  const judge = (verdict: Status) => {
    // Asked again, because a key can come in between two renders.
    const now = sceneNow(player);
    if (!now || !store.get("scene", now.id)) return;
    const isNew = store.get("scene", now.id)?.data.status !== verdict;
    judgeScene(store, now.id, verdict, player.getState().film);
    if (verdict !== "approved" || !isNew) return;
    const next = { sceneId: now.id, number: now.number };
    setSnap(next);
    window.setTimeout(() => setSnap((shown) => (shown === next ? null : shown)), SNAP_MS);
  };
  useCommands(
    VERDICTS.map(({ value, keys, title }) => ({ id: `verdict-${value}`, title, group: "Review", keys, wins: true, run: () => judge(value) })),
  );

  if (!scene || !span) return null;
  return (
    <div className="verdict">
      <h2>
        <span className="data">{span.number}</span> {scene.data.title || "Untitled scene"}
      </h2>
      <SegmentedControl
        label={`Verdict on scene ${span.number}`}
        value={scene.data.status}
        options={VERDICTS.map(({ value, label }) => ({ value, label: value === "approved" && scene.data.status === "approved" ? "Approved" : label }))}
        onChange={judge}
      />
      {snap && (
        <div className="verdict-slate" key={snap.sceneId}>
          <Slate size={132} scene={snap.number} take="OK" production={store.get("scene", snap.sceneId)?.data.title ?? ""} />
        </div>
      )}
    </div>
  );
}

function sceneNow(player: FilmPlayer) {
  const { film, status } = player.getState();
  return film && sceneInMind(film, player.frame, status === "playing");
}
