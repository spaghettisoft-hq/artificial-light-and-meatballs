import "./stage.css";
import "./compare.css";
import { type PointerEvent, type ReactElement, useLayoutEffect, useMemo, useRef, useState } from "react";
import { changedScenes, changedScore, conformFilm, type Film, type SceneChange } from "../film";
import { SegmentedControl } from "../ui";
import { usePlayerKeys } from "./keys";
import type { FilmPlayer } from "./player";
import { PlayButton } from "./StageControls";

export type CompareProps = {
  player: FilmPlayer;
  before: Film;
  after: Film;
  beforeLabel?: string;
  afterLabel?: string;
};

type Mode = "wipe" | "side";
type Side = "before" | "after";

/**
 * Two cuts, lined up scene by scene. The newer cut keeps time, and a scene that is
 * shorter in the older one waits on its last frame. It is a stage of its own, with the
 * playback keys. Pass `useChangedScenes` to the strip to mark what is different.
 */
export function Compare(props: CompareProps): ReactElement {
  const { player, before, after, beforeLabel = "Before", afterLabel = "After" } = props;
  const [mode, setMode] = useState<Mode>("wipe");
  const [sound, setSound] = useState<Side>("after");
  const [split, setSplit] = useState(0.5);
  const fitted = useMemo(() => conformFilm(after, before), [before, after]);
  const changes = useMemo(() => changedScenes(before, after), [before, after]);

  useLayoutEffect(() => {
    player.setFilm(sound === "after" ? after : fitted, { keepFrame: true });
  }, [player, sound, after, fitted]);

  usePlayerKeys(player);

  const drag = (event: PointerEvent<HTMLDivElement>): void => {
    if (event.type === "pointerdown") event.currentTarget.setPointerCapture(event.pointerId);
    if (!event.currentTarget.hasPointerCapture(event.pointerId)) return;
    const box = event.currentTarget.parentElement?.getBoundingClientRect();
    if (box) setSplit(Math.min(1, Math.max(0, (event.clientX - box.left) / box.width)));
  };

  return (
    <div className="alm-compare" data-mode={mode} style={{ "--ratio": after.width / after.height }}>
      <div
        className="alm-compare-pictures"
        style={{ "--split": `${split * 100}%` }}
        onClick={() => player.toggle()}
      >
        <ComparePicture player={player} film={fitted} label={beforeLabel} />
        <ComparePicture player={player} film={after} label={afterLabel} />
        {mode === "wipe" && (
          <div
            className="alm-compare-wipe"
            role="slider"
            tabIndex={0}
            aria-label={`${beforeLabel} and ${afterLabel}`}
            aria-valuemin={0}
            aria-valuemax={100}
            aria-valuenow={Math.round(split * 100)}
            onClick={(event) => event.stopPropagation()}
            onPointerDown={drag}
            onPointerMove={drag}
            onKeyDown={(event) => {
              const step = event.key === "ArrowLeft" ? -0.05 : event.key === "ArrowRight" ? 0.05 : 0;
              if (!step) return;
              event.preventDefault();
              setSplit((now) => Math.min(1, Math.max(0, now + step)));
            }}
          />
        )}
      </div>
      <div className="alm-compare-bar">
        <p className="alm-compare-said">{summary(changes, changedScore(before, after))}</p>
        <PlayButton player={player} />
        <div className="alm-compare-choices">
        <SegmentedControl<Mode>
          label="Layout"
          value={mode}
          onChange={setMode}
          options={[
            { value: "wipe", label: "Wipe" },
            { value: "side", label: "Side by side" },
          ]}
        />
        <SegmentedControl<Side>
          label="Sound"
          value={sound}
          onChange={setSound}
          options={[
            { value: "before", label: `Hear ${beforeLabel}` },
            { value: "after", label: `Hear ${afterLabel}` },
          ]}
        />
        </div>
      </div>
    </div>
  );
}

function ComparePicture(props: { player: FilmPlayer; film: Film; label: string }): ReactElement {
  const { player, film, label } = props;
  const host = useRef<HTMLDivElement>(null);
  useLayoutEffect(() => {
    if (!host.current) return undefined;
    const deck = player.attach(host.current, film, { slots: 3, ahead: 1 });
    return () => player.detach(deck);
  }, [player, film]);
  return (
    <figure>
      <div ref={host} className="alm-compare-picture" />
      <figcaption>{label}</figcaption>
    </figure>
  );
}

/** The scenes to mark on the strip, by id. */
export function useChangedScenes(before: Film, after: Film): ReadonlySet<string> {
  return useMemo(() => {
    const differs = changedScenes(before, after).filter(({ change }) => change !== "same");
    return new Set(differs.map(({ sceneId }) => sceneId));
  }, [before, after]);
}

/** What changed, in a few words. */
function summary(changes: readonly SceneChange[], score: boolean): string {
  const count = (change: SceneChange["change"]): number =>
    changes.filter((one) => one.change === change).length;
  const parts = [
    [count("changed"), "changed"],
    [count("added"), "new"],
    [count("removed"), "cut"],
  ] as const;
  const words = parts.filter(([number]) => number > 0).map(([number, word]) => `${number} ${word}`);
  if (!words.length) return score ? "Only the music changed" : "The same film";
  const total = parts.reduce((sum, [number]) => sum + number, 0);
  return `${total === 1 ? "Scene" : "Scenes"}: ${words.join(", ")}${score ? ". New music" : ""}`;
}
