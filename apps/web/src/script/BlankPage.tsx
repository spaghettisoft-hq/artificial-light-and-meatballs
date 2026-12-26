import { useRef } from "react";
import { writersWords } from "../settings/words";
import { moveTo } from "../shell/router";
import { useEntity, useSelect, useStore } from "../store";
import type { Caret } from "../story/beats";
import { isSeveralLines, parseScript } from "../story/parse";
import { insertScript } from "../story/paste";
import { addScene } from "../story/scenes";
import { Button } from "../ui";
import { useAtWork } from "../writers/at-work";
import { isScript } from "../writers/own-script";
import { startWriters } from "../writers/rounds";
import { startFromScript, startRun } from "../writers/start";
import { useScript } from "./ui-state";

const TAKES = ["See a take on it", "See two takes on it", "See three takes on it"];
const PROMPT = "Write a line, or paste a whole script";

/**
 * A page with nothing on it yet, laid out as the first scene will be, so the first letter makes a
 * scene and nothing moves. A whole script can be pasted straight in.
 */
export function BlankPage() {
  const { projectId, keys, root } = useScript();
  const store = useStore();
  const writers = useSelect((each) => each.settings.now.writers.length);
  const idea = useEntity("project", projectId)?.data.idea;
  const atWork = useAtWork(projectId);
  const heading = useRef<HTMLTextAreaElement>(null);
  const begin = (act: () => Caret | null) => root.current && keys.change(root.current, act);
  const beginWith = (text: string) => begin(() => insertScript(store, projectId, parseScript(text), null));

  /** He sees them at it right here. */
  const begun = (start: typeof startRun) => {
    start(store, projectId);
    moveTo({ view: undefined });
  };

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
      {/* Two of them at once would write over each other, so while they are at it he can only go back to them. */}
      {atWork && (
        <div className="blank-idea">
          {idea && <p>{idea}</p>}
          <Button look="quiet" onClick={() => moveTo({ view: atWork.view })}>
            {atWork.view === "pitches" ? "Back to the pitches" : "Back to the writers"}
          </Button>
        </div>
      )}
      {idea && !atWork && (
        <div className="blank-idea">
          <p>{idea}</p>
          <p>{writersWords(writers)}, one script and a drawing for every scene. You can walk away.</p>
          {isScript(idea) && (
            <Button look="primary" onClick={() => begun(startFromScript)}>
              Use it as the script, without the writers
            </Button>
          )}
          <Button look={isScript(idea) ? "plain" : "primary"} onClick={() => begun(startRun)}>
            Start the writers
          </Button>
          <Button
            look="quiet"
            onClick={() => {
              startWriters(store, projectId);
              moveTo({ view: "pitches" });
            }}
          >
            {TAKES[writers - 1]}
          </Button>
        </div>
      )}
    </section>
  );
}
