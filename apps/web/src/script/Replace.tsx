import { useDeferredValue, useEffect, useMemo, useRef, useState } from "react";
import { moveTo } from "../shell/router";
import { useSelect, useStore } from "../store";
import { findInScript, type Match, patternFor, replaceIn, replaceMatches } from "../story/replace";
import { Button, IconButton } from "../ui";
import { Replace as ReplaceIcon, X } from "../ui/icons";
import { useScript, useScriptUi } from "./ui-state";

export function Replace() {
  const open = useScriptUi((ui) => ui.isReplacing);
  return open ? <ReplacePanel /> : null;
}

const plural = (count: number, word: string) => `${count} ${word}${count === 1 ? "" : "s"}`;

/** Changes a word everywhere, as one step. Every change shows before it is made. */
function ReplacePanel() {
  const store = useStore();
  const { projectId, ui } = useScript();
  const [query, setQuery] = useState("");
  const [replacement, setReplacement] = useState("");
  const [skipped, setSkipped] = useState<ReadonlySet<string>>(new Set());
  const [unlocking, setUnlocking] = useState(false);
  const found = useMatches(projectId, useDeferredValue(query));
  const shown = useDeferredValue(replacement);

  const locked = found.filter((match) => match.locked);
  const listed = unlocking ? found : found.filter((match) => !match.locked);
  const chosen = listed.filter((match) => !skipped.has(match.key));
  const count = chosen.reduce((sum, match) => sum + match.count, 0);
  const scenes = new Set(chosen.map((match) => match.sceneId)).size;

  const close = () => ui.openReplace(false);
  const run = () => {
    if (count === 0) return;
    replaceMatches(store, chosen, query, replacement);
    store.say(`Changed ${count} in ${plural(scenes, "scene")}.`);
    close();
  };
  const toggle = (key: string) => {
    const next = new Set(skipped);
    if (!next.delete(key)) next.add(key);
    setSkipped(next);
  };

  return (
    <section
      className="replace"
      aria-label="Find and replace"
      onKeyDown={(event) => {
        if (event.key === "Escape") close();
        else if (event.key === "Enter" && event.target instanceof HTMLInputElement && event.target.type === "text") run();
        else return;
        event.preventDefault();
      }}
    >
      <header>
        <ReplaceIcon />
        <div>
          <input type="text" autoFocus aria-label="Find" placeholder="Find" value={query} spellCheck={false} onChange={(event) => setQuery(event.target.value)} data-own-undo="" />
          <input type="text" aria-label="Change to" placeholder="Change to" value={replacement} onChange={(event) => setReplacement(event.target.value)} data-own-undo="" />
        </div>
        <IconButton label="Close" keys="escape" icon={<X />} onClick={close} />
      </header>
      {query.trim() !== "" && (
        <>
          <ul>
            {listed.map((match) => (
              <li key={match.key}>
                <label>
                  <input type="checkbox" checked={!skipped.has(match.key)} onChange={() => toggle(match.key)} />
                  <Preview match={match} query={query} replacement={shown} />
                </label>
              </li>
            ))}
          </ul>
          <footer>
            {locked.length > 0 && (
              <label className="replace-locked">
                <input type="checkbox" checked={unlocking} onChange={(event) => setUnlocking(event.target.checked)} />
                {locked.length} more in approved scenes. Change them too, and set those back to Revise.
              </label>
            )}
            <span className="replace-count" role="status">
              {count > 0 ? `${count} in ${plural(scenes, "scene")}` : found.length === 0 ? "Not in the script" : "None chosen"}
            </span>
            <Button look="primary" disabled={count === 0} onClick={run} keys="enter">
              {replacement ? "Change" : "Remove"} {count > 0 ? count : ""}
            </Button>
          </footer>
        </>
      )}
    </section>
  );
}

function useMatches(projectId: string, query: string): Match[] {
  const store = useStore();
  // The lists stay the same arrays until something in them changes.
  const scenes = useSelect((each) => each.list("scene", projectId));
  const beats = useSelect((each) => each.list("beat", projectId));
  const shots = useSelect((each) => each.list("shot", projectId));
  return useMemo(() => findInScript(store, projectId, query), [store, projectId, query, scenes, beats, shots]);
}

const AROUND = 38;

/** The words around the first match, with what goes and what comes. Pointing at it shows it on the page. */
function Preview({ match, query, replacement }: { match: Match; query: string; replacement: string }) {
  const { text, label, sceneId, id, place } = match;
  const show = useRef(0);
  useEffect(() => () => clearTimeout(show.current), []);
  const pattern = patternFor(query);
  const hits = pattern ? [...text.matchAll(pattern)] : [];
  const first = hits[0]?.index ?? 0;
  const from = first > AROUND ? text.indexOf(" ", first - AROUND) + 1 : 0;
  const pieces: React.ReactNode[] = [];
  let at = from;
  for (const hit of hits) {
    pieces.push(text.slice(at, hit.index), <del key={`del${hit.index}`}>{hit[0]}</del>);
    if (replacement) pieces.push(<ins key={`ins${hit.index}`}>{replaceIn(hit[0], query, replacement)}</ins>);
    at = hit.index + hit[0].length;
  }
  pieces.push(text.slice(at));
  return (
    <span
      className="replace-preview"
      onPointerEnter={() => {
        show.current = window.setTimeout(() => moveTo({ scene: sceneId, beat: place.kind === "beat" ? id : undefined }), 160);
      }}
      onPointerLeave={() => clearTimeout(show.current)}
    >
      <small>{label}</small>
      <span>
        {from > 0 && "…"}
        {pieces}
      </span>
    </span>
  );
}
