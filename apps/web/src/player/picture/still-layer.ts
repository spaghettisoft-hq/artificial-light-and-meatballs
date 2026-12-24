import { boxAt, boxTransform, focusAt, type StillPicture } from "../../film";

/** A still with a slow move. */
export class StillLayer {
  readonly element: HTMLDivElement;
  ready = false;
  private readonly image: HTMLImageElement;

  constructor(
    document: Document,
    readonly url: string,
    onPicture: () => void,
  ) {
    this.element = document.createElement("div");
    this.element.className = "alm-layer alm-still";
    this.image = document.createElement("img");
    this.image.alt = "";
    this.image.decoding = "async";
    this.image.draggable = false;
    this.image.src = url;
    this.element.append(this.image);
    const done = (): void => {
      this.ready = true;
      onPicture();
    };
    this.image.decode().then(done, done);
  }

  /** `elapsed` may fall between frames, so the move stays smooth on a fast display. */
  render(picture: StillPicture, elapsed: number): void {
    this.image.style.objectFit = picture.fit ?? "";
    this.image.style.transform = boxTransform(boxAt(picture, elapsed));
    this.image.style.setProperty("--focus", focusAt(picture.focus));
  }

  dispose(): void {
    this.element.remove();
  }
}
