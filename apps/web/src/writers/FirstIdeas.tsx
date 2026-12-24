import { useEffect, useState } from "react";
import { useReducedMotion } from "../motion";

/** What everybody thinks of first. A good writer throws these out before the real one comes. */
const TIRED = [
  "Open on a record scratch.",
  "The dog can talk.",
  "It was all a dream.",
  "A narrator explains the joke.",
  "Everybody dances at the end.",
  "Cue the ukulele.",
  "In a world where…",
  "The baby wears sunglasses.",
  "Slow-motion high five.",
  "Grandma raps.",
  "Freeze frame. “That’s me.”",
  "A wise janitor.",
];
const LETTER_MS = 45;
/** How long an idea stands, in letters, before it is crossed out, and then before the next one. */
const DOUBT = 16;
const REST = 22;
const SHOWN = 4;

/** The writer at work before there is anything to read: first ideas, written down and crossed out. */
export function FirstIdeas({ seat }: { seat: number }) {
  const isStill = useReducedMotion();
  const [tick, setTick] = useState(0);
  useEffect(() => {
    const timer = setInterval(() => setTick((now) => now + 1), LETTER_MS);
    return () => clearInterval(timer);
  }, []);

  // Each writer starts somewhere else in the list, and a little later than the last.
  let left = tick - seat * DOUBT;
  const ideas: { key: number; text: string; isOut: boolean }[] = [];
  for (let at = 0; left > 0; at++) {
    const text = TIRED[(seat * 4 + at) % TIRED.length] ?? "";
    ideas.push({ key: at, text: isStill ? text : text.slice(0, left), isOut: left > text.length + DOUBT });
    left -= text.length + DOUBT + REST;
  }
  return (
    <ul className="first-ideas" aria-hidden="true">
      {ideas.slice(-SHOWN).map(({ key, text, isOut }) => (
        <li key={key} data-out={isOut ? "" : undefined}>
          <span>{text}</span>
          {!isOut && <span className="caret" />}
        </li>
      ))}
    </ul>
  );
}
