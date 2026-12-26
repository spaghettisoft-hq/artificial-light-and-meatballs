import { type RefObject, useId, useRef, useState } from "react";
import { isTouch } from "../shell/touch";
import { useStore } from "../store";
import { DOCUMENT_ACCEPT, extractDocumentText } from "../story/extract-document";
import { parseScript } from "../story/parse";
import { insertScript } from "../story/paste";
import { scenesOf } from "../story/read";
import { Button } from "../ui";
import { Upload } from "../ui/icons";
import { useScript } from "./ui-state";

/** Puts scripts from files on the page, word for word and as one step. `problem` says why it couldn't. */
export function useScriptFiles() {
  const { projectId, keys, root } = useScript();
  const store = useStore();
  const [isReading, setReading] = useState(false);
  const [problem, setProblem] = useState<string>();
  const add = async (files: readonly File[]) => {
    if (files.length === 0 || isReading) return;
    setReading(true);
    setProblem(undefined);
    try {
      const texts: string[] = [];
      for (const file of files) texts.push((await extractDocumentText(file)).text);
      const before = new Set(scenesOf(store, projectId).map(({ id }) => id));
      const put = () => {
        insertScript(store, projectId, parseScript(texts.join("\n\n")), null);
        const first = scenesOf(store, projectId).find(({ id }) => !before.has(id));
        // They read it from the top. On a phone the keyboard would be over it.
        return first && !isTouch() ? { id: first.id, field: "title" as const, at: 0 } : null;
      };
      // Once they went to another room there is no page to put the caret on, and the script still comes.
      if (root.current) keys.change(root.current, put);
      else put();
    } catch (error) {
      setProblem(error instanceof Error ? error.message : "ALM can’t read that file. Paste the words instead.");
    } finally {
      setReading(false);
    }
  };
  return { add, isReading, problem };
}

type OwnScriptProps = ReturnType<typeof useScriptFiles> & { /** Somebody has a file over the page. */ isOver: boolean; firstLine: RefObject<HTMLTextAreaElement | null> };

/** The one way to begin: with a script they have. */
export function OwnScript({ add, isReading, problem, isOver, firstLine }: OwnScriptProps) {
  const files = useRef<HTMLInputElement>(null);
  const title = useId();
  return (
    <section className="begin-way" aria-labelledby={title} data-over={isOver ? "" : undefined}>
      <h2 id={title}>I have a script</h2>
      <p>Every word stays as it is, and ALM finds the scenes, on this computer. Drop the file here, or choose it: .docx, .pdf, .fountain, .md or .txt.</p>
      <div className="begin-acts">
        <Button icon={<Upload />} disabled={isReading} onClick={() => files.current?.click()}>
          {isReading ? "Reading it" : "Upload a script"}
        </Button>
        <Button look="quiet" onClick={() => firstLine.current?.focus()}>
          Paste or type it
        </Button>
        <input
          ref={files}
          type="file"
          accept={DOCUMENT_ACCEPT}
          hidden
          aria-label="Upload a script"
          onChange={(event) => {
            const chosen = [...(event.target.files ?? [])];
            // Or the same file a second time would be no change.
            event.target.value = "";
            void add(chosen);
          }}
        />
      </div>
      {problem && (
        <p className="begin-problem" role="alert">
          {problem}
        </p>
      )}
    </section>
  );
}
