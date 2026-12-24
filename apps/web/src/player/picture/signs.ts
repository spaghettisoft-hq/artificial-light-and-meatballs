import type { Film } from "../../film";
import { renderCard, setCardFrame } from "../cards/card";
import { cardLookOf } from "../cards/look";

/** Words over the picture. Drawn fresh for each one, since they are rare and cheap. */
export class Signs {
  private readonly root: HTMLDivElement;
  private readonly shown = new Map<string, HTMLElement>();

  constructor(host: HTMLElement) {
    this.root = document.createElement("div");
    this.root.className = "alm-signs";
    host.append(this.root);
  }

  /** Draws them again, once their typeface has come. */
  redraw(): void {
    for (const card of this.shown.values()) card.remove();
    this.shown.clear();
  }

  render(film: Film, position: number): void {
    const frame = Math.floor(position);
    const live = new Set<string>();
    const { look } = film;
    for (const { id, at, frames, template, text } of film.overlays) {
      if (at > frame) break;
      if (frame >= at + frames) continue;
      const key = `${id}/${JSON.stringify([text, look])}`;
      live.add(key);
      let card = this.shown.get(key);
      if (!card) {
        card = renderCard({ template, text, overlay: true }, {}, cardLookOf(film));
        this.shown.set(key, card);
        this.root.append(card);
      }
      setCardFrame(card, position - at, film.fps);
    }
    for (const [key, card] of this.shown) {
      if (live.has(key)) continue;
      card.remove();
      this.shown.delete(key);
    }
  }
}
