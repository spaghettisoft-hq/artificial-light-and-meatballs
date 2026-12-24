// The page that draws stills, cards and everything laid over the film. It uses the player's own
// layers, so a render and a preview are the same pixels. Nothing here reads a clock: a frame number
// decides everything.
import "../../../apps/web/src/theme/base.css";
import "../../../apps/web/src/player/picture/deck.css";
import "./stage.css";
import { renderCard, setCardFrame } from "../../../apps/web/src/player/cards/card";
import { fitCard } from "../../../apps/web/src/player/cards/fit";
import { CardLayer } from "../../../apps/web/src/player/picture/card-layer";
import { StillLayer } from "../../../apps/web/src/player/picture/still-layer";
import { measureLogo } from "../../../apps/web/src/player/cards/logo";
import type { CardLook } from "../../../apps/web/src/player/cards/look";
import type { Drawing, PlacedOverlay, StageApi, Words } from "./api";

type Part = { element: HTMLElement; draw: (frame: number) => void };

let root = deck();
document.body.append(root);
let parts: Part[] = [];

function deck(): HTMLElement {
  const made = document.createElement("div");
  made.className = "alm-deck";
  return made;
}

async function start(): Promise<void> {
  await Promise.all([...document.fonts].map((font) => font.load()));
}

async function show(drawing: Drawing): Promise<void> {
  await Promise.all((drawing.fonts ?? []).map(({ family, url }) => bringFont(family, url)));
  const picture = await pictureOf(drawing);
  const signs = document.createElement("div");
  signs.className = "alm-signs";
  const overlays = drawing.overlays.map((overlay) => overlayOf(overlay, drawing.fps, drawing.look));
  signs.append(...overlays.map(({ element }) => element));
  parts = [...(picture ? [picture] : []), ...overlays];
  root.classList.toggle("is-clear", !picture);
  root.replaceChildren(...(picture ? [picture.element] : []), signs);
}

const brought = new Set<string>();
async function bringFont(family: string, url: string): Promise<void> {
  if (brought.has(family)) return;
  document.fonts.add(await new FontFace(family, `url("${url}")`).load());
  brought.add(family);
}

function draw(frame: number): void {
  for (const part of parts) part.draw(frame);
}

function looks(count: number): string[] {
  return Array.from({ length: count }, (_, frame) => {
    draw(frame);
    return root.innerHTML;
  });
}

async function pages(drawings: readonly (Drawing & { frame: number })[], paper: { width: string; height: string }): Promise<void> {
  const made: HTMLElement[] = [];
  for (const { frame, ...drawing } of drawings) {
    root = deck();
    await show(drawing);
    draw(frame);
    const page = document.createElement("div");
    page.className = "alm-page";
    // Not in parts of the window. Chromium still has the old window in mind when it begins to print.
    Object.assign(page.style, paper);
    page.append(root);
    made.push(page);
  }
  if (made.length === 0) root = deck();
  document.body.replaceChildren(...(made.length > 0 ? made : [root]));
  // Words can only be measured on a page that is up.
  for (const card of document.body.querySelectorAll<HTMLElement>(".alm-card")) fitCard(card);
}

/** Fonts that PowerPoint has on every Mac and PC. The tall one is close to Bebas Neue. */
const EVERYWHERE = { tall: "Impact", plain: "Arial" };

function words(): Words[] {
  const pen = document.createElement("canvas").getContext("2d");
  if (!pen) return [];
  const found: Words[] = [];
  for (const element of root.querySelectorAll<HTMLElement>(".alm-card *")) {
    const text = [...element.childNodes].filter((node) => node.nodeType === Node.TEXT_NODE && node.nodeValue?.trim());
    if (text.length === 0) continue;
    const style = getComputedStyle(element);
    const size = Number.parseFloat(style.fontSize);
    // The first one it asks for is the brand's own, when it has one for this.
    const family = /^"?(kit-[0-9a-f]+)"?/.exec(style.fontFamily)?.[1];
    const isTall = !family && style.fontFamily.includes("Bebas");
    const isUpper = style.textTransform === "uppercase";
    const broken = text.flatMap((node) => linesOf(node as Text));
    const lines = broken.map(({ line }) => (isUpper ? line.toUpperCase() : line));
    const isBold = Number(style.fontWeight) >= 550;
    const isItalic = style.fontStyle === "italic";
    pen.font = `${isItalic ? "italic " : ""}${isBold && !isTall ? "bold " : ""}100px ${isTall ? EVERYWHERE.tall : EVERYWHERE.plain}`;
    const wide = Math.max(...lines.map((line) => pen.measureText(line).width)) * (size / 100);
    const widest = Math.max(...broken.map(({ width }) => width));
    const box = element.getBoundingClientRect();
    const lineHeight = Number.parseFloat(style.lineHeight) || size * 1.2;
    const align = style.textAlign === "center" ? "center" : /^(right|end)$/.test(style.textAlign) ? "right" : "left";
    // On a picture their box is in the picture already.
    const paper = root.classList.contains("is-clear") ? element.closest(".alm-lower") : null;
    const ground = paper ? getComputedStyle(paper).backgroundColor : "";
    found.push({
      lines, size, lineHeight, align, isTall,
      x: box.x, y: box.y, width: box.width, height: box.height,
      color: hexOf(style.color),
      bold: isBold,
      italic: isItalic,
      ...(family && { family }),
      ...(ground && ground !== "rgba(0, 0, 0, 0)" && { ground: hexOf(ground) }),
      fit: !family && wide > 0 ? Math.min(1, widest / wide) : 1,
    });
  }
  return found;
}

/** Where the browser broke a text into lines, and how wide each came out. */
function linesOf(node: Text): { line: string; width: number }[] {
  const range = document.createRange();
  const lines: { line: string; top: number; left: number; right: number }[] = [];
  for (const { 0: word, index } of node.data.matchAll(/\S+/g)) {
    range.setStart(node, index);
    range.setEnd(node, index + word.length);
    const { top, left, right } = range.getBoundingClientRect();
    const last = lines.at(-1);
    if (last && Math.abs(last.top - top) < 2) {
      last.line += ` ${word}`;
      last.right = right;
    } else lines.push({ line: word, top, left, right });
  }
  return lines.map(({ line, left, right }) => ({ line, width: right - left }));
}

function hexOf(color: string): string {
  const pen = document.createElement("canvas").getContext("2d");
  if (!pen) return "ffffff";
  pen.fillStyle = color;
  pen.fillRect(0, 0, 1, 1);
  return [...pen.getImageData(0, 0, 1, 1).data.slice(0, 3)].map((part) => part.toString(16).padStart(2, "0")).join("");
}

async function pictureOf({ picture, url, logoUrl, fontUrl, look, fps }: Drawing): Promise<Part | undefined> {
  if (!picture) return undefined;
  // The player keeps waiting pictures all but invisible. This one is what people see.
  await Promise.all([url, logoUrl].map((one) => one && loadImage(one)));
  if (picture.type === "card") {
    if (logoUrl) await measureLogo(logoUrl);
    if (fontUrl && picture.text.face) document.fonts.add(await new FontFace(picture.text.face, `url("${fontUrl}")`).load());
    const card = new CardLayer(document, picture, { ...(url && { background: url }), ...(logoUrl && { logo: logoUrl }) }, fps, look);
    card.element.dataset.front = "";
    return { element: card.element, draw: (frame) => card.render(frame) };
  }
  if (!url) throw new Error("A still needs its picture.");
  const still = await new Promise<StillLayer>((resolve) => {
    const made: StillLayer = new StillLayer(document, url, () => resolve(made));
  });
  still.element.dataset.front = "";
  return { element: still.element, draw: (frame) => still.render(picture, frame) };
}

function overlayOf(overlay: PlacedOverlay, fps: number, look: CardLook | undefined): Part {
  const { from, to } = overlay;
  let element: HTMLElement;
  if (overlay.type === "sign") {
    element = renderCard({ template: overlay.template, text: overlay.text, overlay: true }, {}, look);
  } else {
    element = document.createElement("div");
    element.className = `alm-render-${overlay.type}`;
    element.textContent = overlay.text;
    if (overlay.type === "caption" && look?.read) element.style.fontFamily = `"${look.read}", var(--alm-font-sans)`;
  }
  return {
    element,
    draw(frame) {
      element.hidden = frame < from || frame >= to;
      if (overlay.type === "sign") setCardFrame(element, frame - from, fps);
    },
  };
}

async function loadImage(url: string): Promise<void> {
  const image = new Image();
  image.src = url;
  await image.decode().catch(() => {
    throw new Error("A picture in this cut can't be opened.");
  });
}

const unread = (): string[] => root.querySelector<HTMLElement>(".alm-design")?.dataset.unread?.split(" ") ?? [];

const stage: StageApi = { start, show, draw, looks, words, unread, bare: (on) => void root.classList.toggle("is-bare", on), pages };
Object.assign(window, { stage });
