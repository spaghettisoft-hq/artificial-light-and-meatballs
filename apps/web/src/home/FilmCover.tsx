import { useEffect, useRef, useState } from "react";
import { fullOf, posterOf, speaker } from "../media";
import { elementAloud } from "../media/own-sound";
import { Cover } from "../projects/Cover";
import type { EntityOf } from "../protocol";
import { type Store, useSelect } from "../store";
import { Button } from "../ui";
import { Play, X } from "../ui/icons";

/** The newest cut that has been made into a file. */
function latestCut(store: Store, projectId: string): { name: string; file: EntityOf<"asset"> } | undefined {
  const cuts = store.list("cut", projectId).sort((a, b) => b.data.number - a.data.number);
  for (const { data } of cuts) {
    const file = store.get("asset", data.renderAssetId);
    if (file?.data.media === "video") return { name: data.name, file };
  }
  return undefined;
}

type FilmCoverProps = { projectId: string; moving: boolean; hasProduct: boolean; isPlaying: boolean; onPlay: (isOn: boolean) => void };

/** A film's cover. When there is a cut, it plays right here. */
export function FilmCover({ projectId, moving, hasProduct, isPlaying, onPlay }: FilmCoverProps) {
  const name = useSelect((store) => latestCut(store, projectId)?.name);
  const file = useSelect((store) => latestCut(store, projectId)?.file);
  const source = file && fullOf(file.data);
  if (!source) return <Cover projectId={projectId} moving={moving} hasProduct={hasProduct} />;
  return (
    <Cover
      projectId={projectId}
      moving={moving}
      hasProduct={hasProduct}
      instead={isPlaying ? <CutVideo label={name ?? "The latest cut"} source={source} poster={posterOf(file.data)} onEnd={() => onPlay(false)} /> : undefined}
      action={
        <Button look="quiet" className="cover-play" icon={isPlaying ? <X /> : <Play />} onClick={() => onPlay(!isPlaying)}>
          {isPlaying ? "Close" : name}
        </Button>
      }
    />
  );
}

function CutVideo({ label, source, poster, onEnd }: { label: string; source: string; poster: string | null; onEnd: () => void }) {
  const video = useRef<HTMLVideoElement>(null);
  const [isRefused, setRefused] = useState(false);
  useEffect(() => {
    speaker.stop();
    const leave = video.current ? elementAloud(video.current) : undefined;
    // He pressed for it. If the browser still wants to be asked, its own controls are there.
    video.current?.play().catch((error: unknown) => setRefused(error instanceof DOMException && error.name === "NotSupportedError"));
    return leave;
  }, []);
  if (isRefused) return <p className="cover-refused">This browser can’t play {label}. Open the film to watch it.</p>;
  return <video ref={video} src={source} aria-label={label} controls playsInline preload="auto" onEnded={onEnd} {...(poster && { poster })} />;
}
