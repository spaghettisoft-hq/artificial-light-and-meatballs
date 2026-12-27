import { useEffect, useSyncExternalStore } from "react";
import { isGoing } from "../../crew/jobs";
import { useSelect } from "../../store";
import { SlidersHorizontal } from "../../ui/icons";
import type { Desk } from "../desk";
import { shotsOf } from "../edit/shots";
import type { Clip, ClipAction } from "../shot/clip-actions";
import { useRegenerate } from "../shot/Regenerate";
import { Drawer, type FixTarget } from "./Drawer";
import { useFixes, useLanding } from "./fixes";

type Opened = { target: FixTarget; shot: Clip["shot"] };
let opened: Opened | undefined;
const listeners = new Set<() => void>();
const subscribe = (listener: () => void): (() => void) => {
  listeners.add(listener);
  return () => listeners.delete(listener);
};
function show(next: Opened | undefined): void {
  opened = next;
  for (const listener of [...listeners]) listener();
}

/** Beside "Regenerate clip". It opens the effects for the clip under the playhead. */
export const fixWithCode: ClipAction = {
  id: "fix-with-code",
  label: "Fix with Code ($0)",
  icon: <SlidersHorizontal />,
  does: "Opens the effects that fix this clip on this computer, for nothing. The clip stays as it is until a new version takes its place in the cut, and undo takes that back",
  run: (clip) => show({ target: targetOf(clip), shot: clip.shot }),
};

/** Which file, which place in the cut, and which of its frames are on screen. */
function targetOf({ desk, projectId, section, shot }: Clip): FixTarget {
  const asset = desk.assetOf(section.assetId);
  const at = desk.edit && shotsOf(desk.edit).find((one) => one.section.id === section.id)?.was.at;
  const common = { projectId, assetId: section.assetId, name: "Clip", cutId: desk.cut?.id, sectionId: section.id, shotId: shot?.id };
  if (section.type !== "clip" || !asset?.frames) return common;
  // The cut counts in frames of the film, and the file in its own.
  const rate = (asset.fps ?? desk.fps) / desk.fps;
  const [last, from] = [asset.frames, Math.min(asset.frames - 1, Math.floor(section.in * rate + 1e-6))];
  const to = section.hold ? from + 1 : Math.min(last, Math.max(from + 1, Math.ceil((section.in + section.frames) * rate - 1e-6)));
  const frame = section.hold || at === undefined ? from : Math.min(to - 1, Math.max(from, Math.floor((section.in + desk.player.frame - at) * rate + 1e-6)));
  return { ...common, frame, ...((from > 0 || to < last) && { range: [from, to] as const }) };
}

/** The effects for a clip of the cut, and what puts a finished one there. It is in the room and not in the panel, so the film can play on to another shot. */
export function FixClip({ desk, projectId }: { desk: Desk; projectId: string }) {
  const now = useSyncExternalStore(subscribe, () => opened);
  const cutId = useSyncExternalStore((on) => desk.subscribe(on), () => desk.cut?.id);
  const isOurs = now?.target.projectId === projectId;
  useLanding(desk, projectId);
  useEffect(() => () => show(undefined), []);
  // Once another cut is on the table or the cut shows something else there, this has nothing to be about any more.
  const isThere = useSelect((store) => cutId === now?.target.cutId && (store.get("cut", cutId)?.data.sections.some((one) => one.id === now?.target.sectionId && one.type !== "card" && one.assetId === now.target.assetId) ?? false));
  useEffect(() => {
    if (isOurs && !isThere) show(undefined);
  }, [isOurs, isThere]);
  if (!now || !isOurs || !isThere) return null;
  return <Open key={`${now.target.cutId ?? ""}/${now.target.sectionId}/${now.target.assetId}`} desk={desk} opened={now} />;
}

function Open({ opened: { target, shot } }: { desk: Desk; opened: Opened }) {
  const { canAsk, ask } = useRegenerate(target.projectId, shot);
  // Everybody who makes clips is outside, and a private film stays here.
  const isPrivate = useSelect((store) => store.get("project", target.projectId)?.data.workspace === "private");
  return <Drawer target={target} onClose={() => show(undefined)} onAskPaid={canAsk && !isPrivate ? ask : undefined} />;
}

/** How far effects on this clip are, for when the drawer is closed by then. */
export function FixNews({ projectId, assetId }: { projectId: string; assetId: string }) {
  const last = useFixes(projectId, assetId).at(-1);
  const isShown = useSyncExternalStore(subscribe, () => opened?.target.assetId === assetId);
  if (!last || isShown || last.input.preview === "splitWipe" || last.input.preview === "slowMo") return null;
  const { work, result } = last;
  if (isGoing(work)) {
    return (
      <p className="shot-hint" role="status">
        Putting effects on it <span className="data">{Math.round((work.progress?.fraction ?? 0) * 100)}%</span>
      </p>
    );
  }
  if (work.status === "failed") return <p className="shot-hint" role="status">{work.error}</p>;
  return result?.lowConfidenceFrames ? <p className="shot-hint" role="status">ALM lost the logo in {result.lowConfidenceFrames.length} frames, so nothing was made. Open the effects to pin it there.</p> : null;
}
