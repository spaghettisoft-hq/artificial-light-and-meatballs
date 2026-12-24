import { veilCard } from "./veil";

/** Everything here is in hundredths of the card's short side, like `cqmin`, so a size holds at any scale. */
const STEP = 0.25;

/** Breathing room for rounding, so a thumbnail, the stage and a poster never disagree. */
const SLACK = 1.004;
/** A size counts only if letters this much larger break into the same lines. */
const NUDGE = 1.025;

type Fit = { tall: number; isWide: boolean };

const px = (value: string): number => Number.parseFloat(value) || 0;
/** A tile that flies into place is measured at the size it only seems to have. This is how much smaller. */
const scaleOf = (words: HTMLElement, width: number): number => width / px(getComputedStyle(words).width) || 1;

/** How tall the words may get, in whatever unit the CSS says it. */
function roomFor(words: HTMLElement): number {
  words.style.height = "100000px";
  const { height, width } = words.getBoundingClientRect();
  const room = height / scaleOf(words, width);
  words.style.removeProperty("height");
  return room;
}

/** How much room the words take, in fractions of a pixel. Whole pixels would give each scale its own answer. */
function measure(words: HTMLElement): Fit {
  const style = getComputedStyle(words);
  words.style.maxHeight = "none";
  const { height, width } = words.getBoundingClientRect();
  const scale = scaleOf(words, width);
  const inner = (px(style.width) - px(style.paddingLeft) - px(style.paddingRight)) * scale;
  words.style.removeProperty("max-height");
  return { tall: height / scale, isWide: longestWord(words) > inner * SLACK };
}

function longestWord(words: HTMLElement): number {
  const range = document.createRange();
  const walker = document.createTreeWalker(words, NodeFilter.SHOW_TEXT);
  let longest = 0;
  for (let text = walker.nextNode(); text; text = walker.nextNode()) {
    for (const { index, 0: word } of (text.textContent ?? "").matchAll(/\S+/gu)) {
      range.setStart(text, index);
      range.setEnd(text, index + word.length);
      longest = Math.max(longest, range.getBoundingClientRect().width);
    }
  }
  return longest;
}

/**
 * Sets words as large as their box allows. An element asks for it with `data-fit="16 3"`, its largest
 * and smallest size, and its CSS says how tall it may get. A word too long for the box makes the type
 * smaller first, and breaks only when it can't get any smaller.
 */
function fitWords(words: HTMLElement): void {
  const [most = 10, least = 3] = (words.dataset.fit ?? "").split(" ").map(Number);
  const at = (size: number): Fit => {
    words.style.setProperty("--size", String(size));
    return measure(words);
  };
  const isTooBig = (size: number): boolean => {
    const { tall, isWide } = at(size);
    return isWide || tall > room * SLACK;
  };
  delete words.dataset.long;
  const room = roomFor(words);
  let size = most;
  if (isTooBig(most)) {
    let low = 0;
    let high = Math.floor((most - least) / STEP);
    while (low < high) {
      const middle = Math.ceil((low + high) / 2);
      if (isTooBig(least + middle * STEP)) high = middle - 1;
      else low = middle;
    }
    size = least + low * STEP;
  }
  if (isTooBig(size)) {
    words.dataset.long = "";
    while (size > STEP && isTooBig(size)) size *= 0.85;
  }
  // Right at the edge of a line, two scales could break it differently. A step smaller is out of doubt.
  for (let tries = 0; tries < 4 && size > least && at(size * NUDGE).tall > at(size).tall * NUDGE * SLACK; tries++) size -= STEP;
  words.style.setProperty("--size", String(size));
}

const waiting = new WeakSet<HTMLElement>();

/** Sizes the words on a card that is on the page. Again, once its typeface has arrived. */
export function fitCard(card: HTMLElement): void {
  const asking = card.querySelectorAll<HTMLElement>("[data-fit]");
  if (asking.length === 0 || card.clientHeight === 0) return;
  for (const words of asking) {
    fitWords(words);
    const { fontWeight, fontFamily } = getComputedStyle(words);
    const font = `${fontWeight} 16px ${fontFamily}`;
    const text = words.textContent;
    if (waiting.has(words) || !text || document.fonts.check(font, text)) continue;
    waiting.add(words);
    void document.fonts.load(font, text).then(() => (fitWords(words), veilCard(card)), () => undefined);
  }
  veilCard(card);
  card.dataset.fitted = "";
}
