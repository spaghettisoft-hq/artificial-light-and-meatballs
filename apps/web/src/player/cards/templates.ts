import { renderSVG } from "uqr";
import { design } from "./design";
import { logoImage } from "./logo";
import { el, slot, text } from "./dom";
import { memeTemplates } from "./memes";

/** The words on a card, by slot name. Any slot may be missing. */
export type CardText = Readonly<Record<string, string>>;
/** A card is its words and nothing else: the same slots always make the same picture. */
export type CardTemplate = (slots: CardText, logo?: string) => HTMLElement;

/** Short lines are set large and long ones small, in fixed steps so a render matches. */
function size(line: string): string {
  const { length } = [...line];
  return length <= 18 ? "xl" : length <= 48 ? "l" : length <= 110 ? "m" : "s";
}

/** A line with no picture yet, set like a page of screenplay. */
const line: CardTemplate = ({ speaker, line: words, action }) =>
  el(
    "div",
    "alm-card-line",
    slot("speaker", text("p", "alm-card-speaker", speaker)),
    words?.trim()
      ? slot("line", text("p", `alm-card-words alm-size-${size(words)}`, words))
      : text("p", "alm-card-action alm-size-m", action),
    words?.trim() && text("p", "alm-card-direction", action),
  );

/** A scene nobody has written lines for. */
const scene: CardTemplate = ({ title, action }) =>
  el(
    "div",
    "alm-card-line",
    text("p", "alm-card-speaker", title),
    text("p", "alm-card-action alm-size-m", action),
  );

const title: CardTemplate = ({ kicker, title: name, subtitle }) =>
  el(
    "div",
    "alm-card-title",
    slot("kicker", text("p", "alm-card-kicker", kicker)),
    slot("title", text("h1", `alm-card-name alm-size-${size(name ?? "")}`, name)),
    slot("subtitle", text("p", "alm-card-subtitle", subtitle)),
  );

/** "Artificial Light and Meatballs presents", in the beam. */
const presents: CardTemplate = ({ title: name, presents: word = "presents" }) =>
  el(
    "div",
    "alm-card-presents",
    el("div", "alm-beam"),
    el(
      "div",
      "alm-lockup",
      el("p", "alm-lockup-light", "Artificial Light"),
      el(
        "p",
        "alm-lockup-row",
        el("span", "alm-lockup-and", "and"),
        el("span", "alm-lockup-meatballs", "Meatballs"),
      ),
      text("p", "alm-lockup-presents", word),
    ),
    slot("title", text("h1", `alm-card-name alm-presents-name alm-size-${size(name ?? "")}`, name)),
  );

/** A brand's mark, with a line or two under it. */
const mark: CardTemplate = ({ title: words, subtitle }, logo) => {
  return el("div", "alm-card-title alm-card-mark", logoImage(logo), slot("title", text("p", "alm-card-tagline", words)), slot("subtitle", text("p", "alm-card-subtitle", subtitle)));
};

/** A phone with a message or a prompt on it. `background` fills the screen when there is one. */
const app: CardTemplate = ({ time = "9:41", app: name, title: heading, body, button, caption }) =>
  el(
    "div",
    "alm-card-app",
    el(
      "div",
      "alm-phone",
      el("div", "alm-phone-screen"),
      el("div", "alm-phone-bar", el("span", "", time), el("span", "alm-phone-battery")),
      el(
        "div",
        "alm-phone-body",
        slot("app", text("p", "alm-phone-app", name)),
        slot("title", text("h2", "alm-phone-title", heading)),
        slot("body", text("p", "alm-phone-text", body)),
        slot("button", text("p", "alm-phone-button", button)),
      ),
    ),
    slot("caption", text("p", "alm-card-aside", caption)),
  );

/** A name over a picture. */
const lowerThird: CardTemplate = ({ name, role }) =>
  el(
    "div",
    "alm-card-lower",
    el("div", "alm-lower", slot("name", text("p", "alm-lower-name", name)), slot("role", text("p", "alm-lower-role", role))),
  );

/** The last thing anyone sees. `qr` holds the link the code opens. */
const end: CardTemplate = ({ title: name, tagline, link, qr }, logo) =>
  el(
    "div",
    "alm-card-end",
    el(
      "div",
      "alm-end-words",
      logoImage(logo),
      slot("title", text("h1", `alm-card-name alm-size-${size(name ?? "")}`, name)),
      slot("tagline", text("p", "alm-end-tagline", tagline)),
      slot("link", text("p", "alm-end-link", link)),
    ),
    qr?.trim() ? qrCode(qr.trim()) : undefined,
  );

function qrCode(link: string): HTMLElement {
  const box = el("div", "alm-qr");
  // The library returns markup it built from numbers. The link itself is never in it.
  box.innerHTML = renderSVG(link, { border: 2, ecc: "M" });
  box.setAttribute("role", "img");
  box.setAttribute("aria-label", `QR code for ${link}`);
  return box;
}

const missing: CardTemplate = () =>
  el("div", "alm-card-line", el("p", "alm-card-direction", "This picture is missing."));

const TEMPLATES: Readonly<Record<string, CardTemplate>> = {
  line,
  scene,
  title,
  presents,
  mark,
  app,
  "lower-third": lowerThird,
  end,
  missing,
  ...memeTemplates,
  design,
};

export const cardTemplates: readonly string[] = Object.keys(TEMPLATES);

/** An unknown template still shows its words, as a title. */
export function cardTemplate(name: string): CardTemplate {
  return TEMPLATES[name] ?? ((slots) => title({ title: Object.values(slots).join(" · ") }));
}
