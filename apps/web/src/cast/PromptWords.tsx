import { useEffect, useRef } from "react";
import { type PromptPart, promptText } from "./prompt";

/** The exact words a model gets. Something just added lights up here, which is how a note is seen to stick. */
export function PromptWords({ words, who }: { words: readonly PromptPart[]; who: string }) {
  return (
    <section className="prompt-words" aria-labelledby="prompt-words-title">
      <h2 id="prompt-words-title">Every prompt with {who} says</h2>
      <details open={promptText(words).length <= SHORT}>
        <summary>{promptText(words).length > SHORT ? "Read it" : "All of it"}</summary>
        <p data-whole={promptText(words)}>
          {words.map(({ key, text }) => (
            <Piece key={key} text={text} />
          ))}
        </p>
      </details>
    </section>
  );
}

/** More than this is a wall of words, for whoever wants to read it. */
const SHORT = 500;

const settledAt = new WeakMap<Element, true>();

function Piece({ text }: { text: string }) {
  const piece = useRef<HTMLSpanElement>(null);
  const last = useRef<string | null>(null);
  useEffect(() => {
    const element = piece.current;
    const parent = element?.parentElement;
    if (!element || !parent) return;
    // The first paint of a page is old news.
    const isNew = settledAt.has(parent) && last.current !== text;
    last.current = text;
    if (isNew) element.animate?.([{ backgroundColor: "var(--alm-accent-primary-soft)", color: "var(--alm-accent-primary-ink)" }, {}], { duration: 2600, easing: "ease-in" });
    requestAnimationFrame(() => settledAt.set(parent, true));
  }, [text]);
  return <span ref={piece}>{text} </span>;
}
