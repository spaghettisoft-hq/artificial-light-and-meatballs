import "./images.css";
import { useMemo } from "react";
import { TitleCard } from "../art";
import { useEntity, useSelect } from "../store";
import { Artwork } from "./Artwork";
import { readVersion } from "./version";
import { versionsIn } from "./versions";

/** The picture itself on its project's cover: the one he kept, or else the latest. */
export default function CoverArt({ projectId, title }: { projectId: string; title: string }) {
  const keptId = useEntity("project", projectId)?.data.mainCutId;
  const cut = useSelect((store) => {
    const all = versionsIn(store, projectId);
    return (all.find((made) => made.cut.id === keptId) ?? all.at(-1))?.cut;
  });
  const version = useMemo(() => cut && readVersion(cut.data), [cut]);
  if (!version) return <TitleCard title={title} />;
  return (
    <div className="cover-art" style={{ "--ratio": version.width / version.height }}>
      <Artwork version={version} />
    </div>
  );
}
