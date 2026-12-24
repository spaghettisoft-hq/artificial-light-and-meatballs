// A picture he draws on and what he says to it, with nothing around them.
//   /e2e/card.html?scene={id}
import "../src/theme/base.css";
import { createRoot } from "react-dom/client";
import { Ink } from "../src/cards/Ink";
import { draw, hear, useCardNote } from "../src/cards/keep";
import { clock, type Heard, sentencesOf } from "../src/cards/note";
import { restoreLocal } from "../src/store/local";

const scene = new URLSearchParams(location.search).get("scene") ?? "";

function Bench() {
  const note = useCardNote(scene);
  return (
    <main style={{ height: "100vh", overflow: "auto", padding: 20 }}>
      <div data-picture="" style={{ position: "relative", width: "min(800px, 100%)", aspectRatio: "16 / 9", background: "var(--alm-stage)" }}>
        <Ink marks={note.marks} ratio={16 / 9} onDraw={(mark) => draw(scene, mark, "take-1")} onPress={() => document.body.setAttribute("data-pressed", "")} />
      </div>
      <ol style={{ minHeight: 1500 }}>
        {sentencesOf(note).map(({ text, from, marks }) => (
          <li key={from} data-marks={marks.join()}>{text}</li>
        ))}
      </ol>
    </main>
  );
}

declare global {
  interface Window {
    /** As the microphone does it, once a phrase is written down. */
    hear: (heard: Heard) => boolean;
    now: () => number;
  }
}

await restoreLocal("card-bench");
window.hear = (heard) => hear(scene, heard);
window.now = () => clock();
const root = document.getElementById("root");
if (root) createRoot(root).render(<Bench />);
