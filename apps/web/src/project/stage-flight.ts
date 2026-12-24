import { useLayoutEffect, useRef } from "react";
import { arriveAt, layoutRect, leaveFrom, type Rect } from "../motion";
import { here } from "../shell/router";
import type { Layout } from "../shell/rooms";

const FRAME = 16 / 9;
const CARD = "card-frame";
const STAGE = "stage-frame";

/** The picture on the stage, without the black around it or the controls under it. */
const pictureOn = (stage: HTMLElement) => stage.querySelector<HTMLElement>(".alm-stage-frame");

const cardFrame = (sceneId: string | undefined) =>
  sceneId ? document.querySelector<HTMLElement>(`[data-frame="${CSS.escape(sceneId)}"]`) : null;

/** Long enough for the stage to draw a picture it could not draw while it was out of sight. */
const COVER_MS = 100;
let cover: HTMLElement | null = null;

/** The card's own picture goes along, so the stage never shows where the film was before. */
function takeAlong(frame: HTMLElement): void {
  const picture = frame.querySelector("img");
  cover = picture ? new Image() : document.createElement("div");
  if (picture && cover instanceof HTMLImageElement) cover.src = picture.src;
  cover.className = "stage-cover";
}

function layOver(picture: HTMLElement): void {
  const laid = cover;
  cover = null;
  if (!laid) return;
  picture.append(laid);
  window.setTimeout(() => laid.remove(), COVER_MS);
}

/** A card is about to give way to the stage. If its picture is on screen, the stage grows out of it. */
export function leaveCard(sceneId: string | undefined): void {
  const frame = cardFrame(sceneId);
  const rect = frame?.getBoundingClientRect();
  if (!frame || !rect || rect.width === 0 || rect.bottom < 0 || rect.top > innerHeight) return;
  leaveFrom(CARD, rect);
  takeAlong(frame);
}

/**
 * The stage and the cards on the wall are one picture. It grows out of a card when the wall gives
 * way, and shrinks back into the card when the wall returns.
 */
export function useStageFlight(body: React.RefObject<HTMLElement | null>, layout: Layout): void {
  const resting = useRef<Rect | null>(null);
  useLayoutEffect(() => {
    const stage = body.current?.querySelector<HTMLElement>(".stage");
    if (!stage) return undefined;
    if (layout === "alone") {
      const place = here();
      const frame = cardFrame(place.kind === "project" ? place.at.scene : undefined);
      if (!frame || !resting.current || resting.current.width === 0) return undefined;
      frame.scrollIntoView({ block: "nearest" });
      leaveFrom(STAGE, resting.current);
      arriveAt(frame, STAGE, FRAME);
      return undefined;
    }
    const picture = pictureOn(stage);
    if (arriveAt(stage, CARD, FRAME, picture) && picture) layOver(picture);
    const measure = () => {
      resting.current = layoutRect(pictureOn(stage) ?? stage);
    };
    measure();
    if (typeof ResizeObserver === "undefined") return undefined;
    const observer = new ResizeObserver(measure);
    observer.observe(stage);
    return () => observer.disconnect();
  }, [body, layout]);
}
