import { useEffect, useLayoutEffect, useRef, useState } from "react";
import { Slate } from "../art";
import { scenePicture } from "../projects/film-facts";
import { renderCard, setCardFrame } from "../player";
import type { CardPicture } from "../film";
import { mediaUrl } from "../media";
import { measureLogo } from "../player/cards/logo";
import { useCardLook } from "../player/cards/use-look";
import { placeBehind } from "../production/place-picture";
import { drawingNews, isInLine } from "../production/stills";
import { same, useEntity, useSelect, useStore } from "../store";
import { bookendOf, cardWords, firstLine, type Scene } from "../story/read";
import { Button } from "../ui";
import { usePending } from "./frames";

const SLATE_MS = 900;

/** A scene's picture on black. Without one, its first line stands in, as it does when the film plays. */
export function Frame({ scene, number }: { scene: Scene; number: number }) {
  const picture = useSelect((store) => scenePicture(store, scene.id));
  const words = useSelect((store) => {
    if (picture) return "";
    const line = firstLine(store, scene);
    // In a talk the heading is the slide.
    return store.get("project", scene.projectId)?.data.type === "presentation" ? scene.data.title || line : line || scene.data.title;
  });
  const card = useSelect((store): CardPicture | undefined => {
    const bookend = bookendOf(store, scene);
    if (picture || bookend?.type === "card") return bookend?.type === "card" ? bookend : undefined;
    const title = cardWords(store, scene);
    return title === undefined ? undefined : { type: "card", template: "title", text: { title } };
  }, same);
  const news = useSelect((store) => drawingNews(store, scene), same);
  const isNext = useSelect((store) => isInLine(store, scene));
  // The place is there before its people are.
  const place = useSelect((store) => (picture || card ? undefined : placeBehind(store, scene)));
  const pending = usePending(scene);
  const src = pending?.picture ?? picture;
  return (
    <>
      {pending?.mime.startsWith("video/") ? (
        <video src={pending.picture} muted playsInline />
      ) : src ? (
        <Picture src={src} />
      ) : (
        card !== undefined ? <TitleCard card={card} projectId={scene.projectId ?? ""} /> : (
          <>
            {place && <img className="frame-place" src={mediaUrl(place)} alt="" draggable={false} decoding="async" />}
            <span className="frame-words">{words}</span>
          </>
        )
      )}
      {isNext && !news && <span className="frame-news">In line to be drawn</span>}
      {news && <span className="frame-news" data-news={news.type}>{news.type === "drawing" ? "Drawing" : news.words}</span>}
      <Clap status={scene.data.status} number={number} />
    </>
  );
}

/** A new picture comes in over the one that was there, so a card he is looking at never blinks. */
function Picture({ src }: { src: string }) {
  const [up, setUp] = useState(src);
  // His own file goes from this device to the studio, and it is the same picture.
  if (src !== up && [src, up].some((each) => each.startsWith("blob:"))) setUp(src);
  return (
    <>
      <img src={up} alt="" draggable={false} decoding="async" />
      {src !== up && <img key={src} className="frame-next" src={src} alt="" draggable={false} decoding="async" onLoad={({ currentTarget }) => currentTarget.toggleAttribute("data-here", true)} onAnimationEnd={() => setUp(src)} onError={() => setUp(src)} />}
    </>
  );
}

/** Words on screen as the film sets them, once they have come in. */
function TitleCard({ card, projectId }: { card: CardPicture; projectId: string }) {
  const look = useCardLook({ projectId });
  const box = useRef<HTMLSpanElement>(null);
  const file = useEntity("asset", card.logo)?.data;
  const logo = file && mediaUrl(file.derived.proxy ?? file.sha256);
  useLayoutEffect(() => {
    let isWanted = true;
    const draw = () => {
      if (!isWanted) return;
      const drawn = renderCard(card, { ...(logo && { logo }) }, look);
      box.current?.replaceChildren(drawn);
      setCardFrame(drawn, 1000, 24);
    };
    draw();
    if (logo) void measureLogo(logo).then(draw);
    return () => {
      isWanted = false;
    };
  }, [card, logo, look]);
  return <span className="frame-card" ref={box} />;
}

/** A clip goes in silent, because a personal one should. He has a few seconds to say otherwise. */
export function KeepSound({ scene }: { scene: Scene }) {
  const store = useStore();
  const pending = usePending(scene);
  if (pending?.phase !== "asking") return null;
  return (
    <Button className="card-keep" onClick={() => store.uploads.keepSound(pending.id)}>
      Keep its sound
    </Button>
  );
}

/** The slate snaps on the card the moment a scene is approved, and is gone before the next one. */
function Clap({ status, number }: { status: string; number: number }) {
  const last = useRef(status);
  const [snapping, setSnapping] = useState(false);
  useEffect(() => {
    if (last.current === status) return undefined;
    last.current = status;
    if (status !== "approved") {
      setSnapping(false);
      return undefined;
    }
    setSnapping(true);
    const timer = window.setTimeout(() => setSnapping(false), SLATE_MS);
    return () => window.clearTimeout(timer);
  }, [status]);
  if (!snapping) return null;
  return (
    <span className="clap" aria-hidden="true">
      <Slate size="100%" production="Approved" scene={number} take="1" roll="A" />
    </span>
  );
}
