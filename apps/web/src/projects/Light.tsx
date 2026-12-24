import { useEffect, useRef } from "react";
import { TitleCard } from "../art";

const WIDE = 7;
const HIGH = 4;

/**
 * What lies beside a tall or square film: its own picture, soft and dark. It is drawn very small, and
 * stretching it makes it soft. A blur in CSS looks the same and holds up scrolling.
 */
export function Light({ picture }: { picture: string | null }) {
  const canvas = useRef<HTMLCanvasElement>(null);
  useEffect(() => {
    if (!picture) return undefined;
    let isHere = true;
    const image = new Image();
    image.src = picture;
    const draw = () => {
      const context = isHere && canvas.current?.getContext("2d");
      if (!context) return;
      const { naturalWidth: width, naturalHeight: height } = image;
      const part = Math.min(width / WIDE, height / HIGH);
      context.imageSmoothingQuality = "high";
      context.drawImage(image, (width - WIDE * part) / 2, (height - HIGH * part) / 2, WIDE * part, HIGH * part, 0, 0, WIDE, HIGH);
    };
    // Without it the field is black, as it always was.
    image.decode?.().then(draw, () => undefined);
    return () => {
      isHere = false;
    };
  }, [picture]);
  return <div className="cover-light">{picture ? <canvas ref={canvas} width={WIDE} height={HIGH} /> : <TitleCard title="" />}</div>;
}
