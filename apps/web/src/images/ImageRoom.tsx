import "./images.css";
import { useMemo } from "react";
import { useSpot } from "../shell/router";
import { useSelect, useStore } from "../store";
import { Compare } from "./Compare";
import { Desk } from "./Desk";
import { PictureApproval } from "./NewPicture";
import { Start } from "./Start";
import { readVersion } from "./version";
import { headOf, sizesIn, versionsIn } from "./versions";
import { Wall } from "./Wall";

/** Posters, social cards, thumbnails and logos. It starts with five, he picks one, and it grows. */
export default function ImageRoom({ projectId }: { projectId: string }) {
  const store = useStore();
  const isHere = useSelect((each) => each.hasProject(projectId));
  const cuts = useSelect((each) => each.list("cut", projectId));
  // Made from the cuts, so typing in one version draws nothing else again.
  const all = useMemo(() => versionsIn(store, projectId), [store, projectId, cuts]);
  const cutId = useSpot((at) => at.cut);
  const view = useSpot((at) => at.view);
  const cut = cuts.find(({ id }) => id === cutId);
  const head = cut && all.find((made) => made.cut.id === headOf(all, cut));
  const version = useMemo(() => cut && readVersion(cut.data), [cut]);
  const sizes = useMemo(() => (head ? sizesIn(store, head.cut) : []), [store, head, cuts]);

  if (!isHere) return null;
  return (
    <>
      <PictureApproval projectId={projectId} />
      {all.length === 0 || view === "new" ? (
        <Start projectId={projectId} />
      ) : view === "compare" && all.length > 1 ? (
        <Compare projectId={projectId} versions={all} firstId={head?.cut.id} />
      ) : cut && version && head ? (
        <Desk projectId={projectId} made={{ cut, version }} head={head} sizes={sizes} count={all.length} />
      ) : (
        <Wall projectId={projectId} versions={all} />
      )}
    </>
  );
}
