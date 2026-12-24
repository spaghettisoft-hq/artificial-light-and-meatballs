import type { CardPicture } from "../../film";
import { type CardFiles, renderCard, setCardFrame } from "../cards/card";
import type { CardLook } from "../cards/look";

/** Words on the screen, drawn by the browser. Ready the moment it is made. */
export class CardLayer {
  readonly element: HTMLDivElement;
  readonly ready = true;
  private readonly card: HTMLElement;

  constructor(
    document: Document,
    picture: CardPicture,
    files: CardFiles,
    private readonly fps: number,
    look?: CardLook,
  ) {
    this.element = document.createElement("div");
    this.element.className = "alm-layer";
    this.card = renderCard(picture, files, look);
    this.element.append(this.card);
  }

  render(elapsed: number): void {
    setCardFrame(this.card, elapsed, this.fps);
  }

  dispose(): void {
    this.element.remove();
  }
}
