import { useSyncExternalStore } from "react";

/** The chosen scenes. Kept outside React, so choosing one card renders one card. */
export class Selection {
  private ids: ReadonlySet<string> = new Set();
  /** Where a Shift choice starts, and what was chosen before it. */
  private anchor: string | null = null;
  private before: ReadonlySet<string> = new Set();
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  current = (): ReadonlySet<string> => this.ids;
  has = (id: string): boolean => this.ids.has(id);

  toggle(id: string): void {
    const next = new Set(this.ids);
    if (!next.delete(id)) next.add(id);
    this.anchor = id;
    this.before = next;
    this.set(next);
  }

  /** Everything from the last one chosen to this one, on top of what he had already chosen elsewhere. */
  extendTo(id: string, order: readonly string[], from: string | null = null): void {
    const start = order.indexOf(this.anchor ?? from ?? id);
    const end = order.indexOf(id);
    if (start < 0 || end < 0) return;
    this.anchor ??= from ?? id;
    this.set(new Set([...this.before, ...order.slice(Math.min(start, end), Math.max(start, end) + 1)]));
  }

  set(ids: ReadonlySet<string>): void {
    this.ids = ids;
    if (ids.size === 0) {
      this.anchor = null;
      this.before = ids;
    }
    for (const notify of [...this.listeners]) notify();
  }

  /** Lets go of scenes that are not there any more. */
  keep(order: readonly string[]): void {
    const left = [...this.ids].filter((id) => order.includes(id));
    if (left.length === this.ids.size) return;
    this.before = new Set([...this.before].filter((id) => order.includes(id)));
    this.set(new Set(left));
  }

  clear = (): void => {
    if (this.ids.size > 0) this.set(new Set());
  };
}

export const useIsSelected = (selection: Selection, id: string): boolean =>
  useSyncExternalStore(selection.subscribe, () => selection.has(id));

export const useSelected = (selection: Selection): ReadonlySet<string> =>
  useSyncExternalStore(selection.subscribe, selection.current);
