import { useRef } from "react";
import { useDropTarget } from "../media";
import { useStore } from "../store";
import type { Caret } from "../story/beats";
import { isSeveralLines, parseScript } from "../story/parse";
import { insertScript } from "../story/paste";
import { addScene } from "../story/scenes";
import { OwnScript, useScriptFiles } from "./OwnScript";
import { useScript } from "./ui-state";
import { WithAlm } from "./WithAlm";

const PROMPT = "Write a line, or paste a whole script";

/**
 * A page with nothing on it yet, laid out as the first scene will be, so the first letter makes a
 * scene and nothing moves. A whole script can be pasted straight in. Under it are the two ways to begin: with a
 * script from a file, or with ALM.
 */
export function BlankPage() {
  const { projectId, keys, root } = useScript();
  const store = useStore();
  const heading = useRef<HTMLTextAreaElement>(null);
  const firstLine = useRef<HTMLTextAreaElement>(null);
  const files = useScriptFiles();
  const { over, target } = useDropTarget(({ files: dropped }) => void files.add(dropped), "files");
  const begin = (act: () => Caret | null) => root.current && keys.change(root.current, act);
  const beginWith = (text: string) => begin(() => insertScript(store, projectId, parseScript(text), null));

  // Dictation, accents and other scripts build a word over several steps. The field stays until it is whole.
  const onWords = (make: (text: string) => Caret | null) => {
    const take = (text: string) => {
      // Dictation can bring a whole script at once, without a paste.
      if (isSeveralLines(text)) beginWith(text);
      else if (text) begin(() => make(text));
    };
    return {
      onInput: (event: React.InputEvent<HTMLTextAreaElement>) => {
        if (!event.nativeEvent.isComposing) take(event.currentTarget.value);
      },
      onCompositionEnd: (event: React.CompositionEvent<HTMLTextAreaElement>) => take(event.currentTarget.value),
    };
  };

  const paste = (event: React.ClipboardEvent) => {
    const text = event.clipboardData.getData("text/plain");
    if (!text.trim().includes("\n")) return;
    event.preventDefault();
    beginWith(text);
  };
  return (
    <div {...target}>
      <section className="scene blank-page" aria-label="A new script" onPaste={paste}>
        <header className="scene-head">
          <span className="scene-number data">1</span>
          <h2 className="field field-title">
            <span className="inline-text" data-value="Where are we?">
              <textarea
                ref={heading}
                rows={1}
                aria-label="Scene heading"
                placeholder="Where are we?"
                {...onWords((title) => {
                  const { sceneId } = addScene(store, projectId, 0, {}, { title });
                  return { id: sceneId, field: "title", at: title.length };
                })}
              />
            </span>
          </h2>
        </header>
        <div className="beat">
          <div className="field field-line">
            <span className="inline-text" data-value={PROMPT}>
              <textarea
                ref={firstLine}
                autoFocus
                rows={1}
                aria-label="First line"
                placeholder={PROMPT}
                onKeyDown={(event) => {
                  if (event.key !== "ArrowUp") return;
                  event.preventDefault();
                  heading.current?.focus();
                }}
                {...onWords((line) => ({ id: addScene(store, projectId, 0, { line }).beatId, field: "line", at: line.length }))}
              />
            </span>
          </div>
        </div>
      </section>
      <div className="begin">
        <OwnScript {...files} isOver={over} firstLine={firstLine} />
        <WithAlm projectId={projectId} />
      </div>
    </div>
  );
}
