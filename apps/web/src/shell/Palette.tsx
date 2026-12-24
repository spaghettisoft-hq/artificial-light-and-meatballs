import { useDeferredValue, useId, useMemo, useState } from "react";
import { TitleCard } from "../art";
import { MarkOf } from "../products/Mark";
import { useStore } from "../store";
import { KeyHint } from "../ui";
import { ArrowRight, MessageCircle, Search } from "../ui/icons";
import { allFinders, type Command, type Hit, keysOf, useAllCommands } from "./commands";
import { pieces, score } from "./match";
import { Overlay } from "./Overlay";
import { go } from "./router";

type Row = { id: string; title: string; detail?: string; picture?: string; product?: string; keys?: string; icon?: React.ReactNode; run: () => void };
type Group = { label: string; rows: Row[] };

type PaletteProps = {
  open: boolean;
  onClose: () => void;
  /** Sends a sentence to the crew. Null when no film is open. */
  onAsk: ((prompt: string) => void) | null;
};

/** Cmd+K. Finds projects, scenes and lines, and runs anything with a name. */
export function Palette({ open, onClose, onAsk }: PaletteProps) {
  return (
    <Overlay open={open} onClose={onClose} label="Find anything" className="palette">
      <Finder onClose={onClose} onAsk={onAsk} />
    </Overlay>
  );
}

function Finder({ onClose, onAsk }: Omit<PaletteProps, "open">) {
  const store = useStore();
  const commands = useAllCommands();
  const [query, setQuery] = useState("");
  const [at, setAt] = useState(0);
  const listId = useId();
  // Typing stays instant even when a search is slow.
  const searched = useDeferredValue(query);
  const found = useMemo((): Group[] => {
    const hits = allFinders()
      .map((finder) => ({ label: finder.label, hits: finder.find(searched.trim(), store) }))
      .filter(({ hits }) => hits.length > 0)
      .map(({ label, hits }) => ({ label, best: hits[0]?.rank ?? 0, rows: hits.map(rowOfHit) }));
    const matched = matchCommands(commands, searched.trim());
    const all = [...hits, { label: "Commands", best: matched[0]?.rank ?? 0, rows: matched.map(({ command }) => rowOfCommand(command)) }];
    return all.filter(({ rows }) => rows.length > 0).sort((a, b) => (searched.trim() ? b.best - a.best : 0));
  }, [searched, commands, store]);
  // Last, so a name still opens with Return. A sentence matches nothing else, and goes to the crew.
  // It is made from what he typed and not from the search, which may be a letter behind.
  const prompt = query.trim();
  const groups = [...found];
  if (onAsk && prompt) groups.push({ label: "The crew", rows: [{ id: "ask", title: prompt, detail: "Ask the crew", icon: <MessageCircle />, run: () => onAsk(prompt) }] });

  const rows = groups.flatMap((group) => group.rows);
  const active = Math.min(at, rows.length - 1);
  const choose = (row: Row | undefined) => {
    if (!row) return;
    onClose();
    // The dialog gives focus back first, so the command can take it.
    requestAnimationFrame(row.run);
  };

  return (
    <div className="palette-body">
      <label className="palette-field">
        <Search />
        <input
          autoFocus
          role="combobox"
          aria-expanded
          aria-controls={listId}
          aria-activedescendant={rows[active] ? `${listId}-${active}` : undefined}
          aria-label="Find a project, a scene, a line or a command"
          placeholder={onAsk ? "Find something, or tell the crew what to do" : "Find a project, a scene, a line…"}
          spellCheck={false}
          autoComplete="off"
          value={query}
          onChange={(event) => {
            setQuery(event.target.value);
            setAt(0);
          }}
          onKeyDown={(event) => {
            const step = event.key === "ArrowDown" ? 1 : event.key === "ArrowUp" ? -1 : 0;
            if (step !== 0) {
              event.preventDefault();
              const next = (active + step + rows.length) % Math.max(1, rows.length);
              setAt(next);
              document.getElementById(`${listId}-${next}`)?.scrollIntoView({ block: "nearest" });
            } else if (event.key === "Enter" && !event.nativeEvent.isComposing) {
              event.preventDefault();
              choose(rows[active]);
            } else if (event.key === "k" && (event.metaKey || event.ctrlKey)) {
              event.preventDefault();
              onClose();
            }
          }}
        />
      </label>
      <div className="palette-results" role="listbox" id={listId} aria-label="Results">
        {rows.length === 0 && <p className="palette-none">Nothing by that name. The crew checked behind the reels.</p>}
        {groups.map((group) => (
          <div key={group.label} role="group" aria-label={group.label}>
            <h3>{group.label}</h3>
            {group.rows.map((row) => {
              const index = rows.indexOf(row);
              return (
                // Focus stays in the field, which points here with aria-activedescendant.
                <div
                  key={row.id}
                  id={`${listId}-${index}`}
                  role="option"
                  aria-label={row.title}
                  aria-selected={index === active}
                  className="palette-row"
                  onPointerMove={() => index !== active && setAt(index)}
                  onClick={() => choose(row)}
                >
                  {row.picture !== undefined ? (
                    <span className="palette-picture">{row.picture ? <img src={row.picture} alt="" /> : <TitleCard title="" />}</span>
                  ) : (
                    <span className="palette-icon">{row.icon ?? (row.product ? <MarkOf id={row.product} /> : <ArrowRight />)}</span>
                  )}
                  <span className="palette-title">
                    {pieces(searched, row.title).map((piece, n) => (
                      // The pieces of one string never move.
                      <span key={n} data-hit={piece.hit ? "" : undefined}>
                        {piece.text}
                      </span>
                    ))}
                  </span>
                  {row.detail && row.product && row.picture !== undefined && <MarkOf id={row.product} />}
                  {row.detail && <span className="palette-detail">{row.detail}</span>}
                  {row.keys && <KeyHint keys={row.keys} />}
                </div>
              );
            })}
          </div>
        ))}
      </div>
    </div>
  );
}

const rowOfHit = ({ id, title, detail, picture, product, href }: Hit): Row => ({
  id,
  title,
  ...(detail && { detail }),
  ...(picture !== undefined && { picture }),
  ...(product && { product }),
  run: () => go(href),
});

const rowOfCommand = (command: Command): Row => {
  const [keys] = keysOf(command);
  return { id: command.id, title: command.title, icon: command.icon, run: () => command.run(), ...(keys && { keys }) };
};

function matchCommands(commands: readonly Command[], query: string): { command: Command; rank: number }[] {
  const listed = commands.filter((command) => !command.keyOnly && command.id !== "palette");
  if (!query) return listed.slice(0, 7).map((command) => ({ command, rank: 0 }));
  return listed
    .map((command) => ({ command, rank: score(query, `${command.title} ${command.words ?? ""}`) }))
    .filter(({ rank }) => rank > 0)
    .sort((a, b) => b.rank - a.rank)
    .slice(0, 6);
}
