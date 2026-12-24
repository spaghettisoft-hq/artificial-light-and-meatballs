import { useEffect, useRef, useState } from "react";
import { same, useSelect, useStore } from "../store";
import type { Desk } from "./desk";
import { levelsOf, litFrame } from "./fade";

/**
 * Many films fade in from black, and a black stage looks broken. Until the playhead moves or he touches the
 * first shot, such a film shows its first picture that is all there.
 */
export function Opening({ desk, cutId }: { desk: Desk; cutId: string }) {
  const { player, fps } = desk;
  const store = useStore();
  const host = useRef<HTMLDivElement>(null);
  const [touched, setTouched] = useState<string>();
  const [lit, setLit] = useState<{ cutId: string; frame: number }>();
  const first = useSelect((each) => each.get("cut", cutId)?.data.sections[0]);
  const clip = first?.type === "clip" && first.in === 0 && !first.hold ? first : undefined;
  const asset = useSelect((each) => each.get("asset", clip?.assetId)?.data);
  const frames = clip?.frames ?? 0;
  useEffect(() => {
    const opened = store.get("cut", cutId)?.data.sections[0];
    // The desk may still be busy with another cut.
    const isChanged = () => desk.cut?.id === cutId && !same(desk.edit?.sections[0], opened);
    const look = () => (player.frame > 0 || player.getState().status === "playing" || isChanged()) && setTouched(cutId);
    look();
    const stops = [player.onFrame(look), player.subscribe(look), desk.subscribe(look)];
    return () => stops.forEach((stop) => stop());
  }, [store, desk, player, cutId]);
  useEffect(() => {
    if (!asset?.frames || !asset.fps) return undefined;
    const facts = { frames: asset.frames, fps: asset.fps };
    let isGone = false;
    levelsOf(asset).then(
      (levels) => !isGone && setLit({ cutId, frame: Math.round((litFrame(levels, facts) * fps) / facts.fps) }),
      // Without its filmstrip nobody can tell, and the film shows itself.
      () => undefined,
    );
    return () => {
      isGone = true;
    };
  }, [asset, cutId, fps]);

  const frame = lit?.cutId === cutId && touched !== cutId && lit.frame < frames ? lit.frame : 0;
  useEffect(() => {
    if (!frame || !host.current) return undefined;
    const preview = player.preview(host.current);
    preview.show(frame);
    return () => preview.dispose();
  }, [player, frame]);
  return frame > 0 && <div ref={host} className="cut-opening" />;
}
