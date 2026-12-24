import { useMemo, useRef, useState } from "react";

export type Selection = {
  ids: ReadonlySet<string>;
  /** Shift selects everything between the last one touched and this one. */
  toggle: (id: string, through?: boolean) => void;
  add: (ids: readonly string[]) => void;
  clear: () => void;
};

const NOBODY: ReadonlySet<string> = new Set();

/** Which files are picked. Only files on the wall count, so nothing hidden is ever changed. */
export function useSelection(order: readonly string[]): Selection {
  const [picked, setPicked] = useState(NOBODY);
  const anchor = useRef<string | null>(null);
  const latest = useRef(order);
  latest.current = order;
  const ids = useMemo(() => {
    if (picked.size === 0) return NOBODY;
    const shown = order.filter((id) => picked.has(id));
    return shown.length === 0 ? NOBODY : new Set(shown);
  }, [picked, order]);
  const actions = useMemo(
    () => ({
      toggle: (id: string, through = false) => {
        const from = anchor.current === null ? -1 : latest.current.indexOf(anchor.current);
        const to = latest.current.indexOf(id);
        anchor.current = id;
        if (through && from >= 0) {
          const between = latest.current.slice(Math.min(from, to), Math.max(from, to) + 1);
          setPicked((old) => new Set([...old, ...between]));
          return;
        }
        setPicked((old) => {
          const next = new Set(old);
          if (!next.delete(id)) next.add(id);
          return next;
        });
      },
      add: (more: readonly string[]) => setPicked((old) => new Set([...old, ...more])),
      clear: () => {
        anchor.current = null;
        setPicked(NOBODY);
      },
    }),
    [],
  );
  return { ids, ...actions };
}
