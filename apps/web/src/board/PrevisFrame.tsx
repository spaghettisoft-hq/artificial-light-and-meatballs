import { same, useSelect } from "../store";
import type { Scene } from "../story/read";
import { Frame } from "./Frame";
import { previsNews } from "./previs";

/** A scene in 3D on its card: the first frame of its clip, or what it had before until that is there. */
export function PrevisFrame({ scene, number }: { scene: Scene; number: number }) {
  const news = useSelect((store) => previsNews(store, scene), same);
  const words = news?.type === "filming" ? "Filming in 3D" : news?.type === "failed" ? "It couldn’t be filmed" : news ? "In 3D, not filmed yet" : "In 3D";
  return (
    <>
      <Frame scene={scene} number={number} />
      <span className="frame-news frame-3d" data-news={news?.type === "filming" ? "drawing" : news?.type}>{news?.type === "old" || news?.type === "longer" ? "In 3D, from before your change" : words}</span>
    </>
  );
}
