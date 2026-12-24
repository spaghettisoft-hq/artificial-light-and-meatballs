import "./cards.css";
import "./memes.css";
import "./design.css";
import type { CardPicture } from "../../film";
import { fitCard } from "./fit";
import { type CardLook, wear } from "./look";
import { cardTemplate } from "./templates";

export type Card = Pick<CardPicture, "template" | "text" | "background" | "logo"> & {
  /** Draws on nothing, to sit over a picture. */
  overlay?: boolean;
};

/** Addresses of the pictures on a card. */
export type CardFiles = { background?: string; logo?: string };

/** Slots that say how a brand's card looks. They are never words on it. */
const LOOK = { ground: "--card-color", ink: "--card-ink", accent: "--blue", face: "--card-face" } as const;
const isColor = (value: string): boolean => /^#[0-9a-f]{3,8}$/iu.test(value);

/**
 * Draws a card. The page must load `theme/base.css`, which brings the fonts. Everything is sized from the card's own box, so the same element
 * fits a thumbnail, the stage and a 1920 pixel render.
 */
export function renderCard(card: Card, { background: backgroundUrl, logo }: CardFiles = {}, look?: CardLook): HTMLElement {
  const root = document.createElement("div");
  root.className = "alm-card";
  root.dataset.template = card.template;
  if (card.overlay) root.dataset.overlay = "";
  const { background } = card;
  if (backgroundUrl) {
    root.style.setProperty("--card-image", `url("${encodeURI(backgroundUrl)}")`);
    root.dataset.image = "";
  } else if (background && isColor(background)) {
    root.style.setProperty("--card-color", background);
  }
  for (const [slot, property] of Object.entries(LOOK)) {
    const value = card.text[slot];
    if (value && (slot === "face" ? /^[\w ]+$/u.test(value) : isColor(value))) root.style.setProperty(property, slot === "face" ? `"${value}"` : value);
  }
  root.append(cardTemplate(card.template)(card.text, logo));
  wear(root, card.template, look);
  return root;
}

const ENTER_SECONDS = 0.6;

/**
 * Puts a card on one of its frames, counted from when it appears. This is the only
 * thing that moves a card. There are no clocks and no CSS animations, so a renderer can
 * step through the frames in any order and always get the same picture.
 */
export function setCardFrame(card: HTMLElement, frame: number, fps: number): void {
  const enter = Math.min(1, Math.max(0, frame / (ENTER_SECONDS * fps)));
  card.style.setProperty("--enter", (1 - (1 - enter) ** 3).toFixed(4));
  if (card.dataset.fitted === undefined && card.isConnected) fitCard(card);
}
