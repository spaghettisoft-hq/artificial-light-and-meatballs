import type { ScriptKeys } from "./keys";
import { createContext, use, useSyncExternalStore } from "react";

/** What a menu was opened on. */
export type MenuTarget = { kind: "beat" | "scene" | "status"; id: string; anchor: HTMLElement };

/**
 * What is open on a script right now. It is kept outside React state so that opening the
 * alternates on one line renders that line and not the other three hundred.
 */
export class ScriptUi {
  alternatesFor: string | null = null;
  menu: MenuTarget | null = null;
  isReplacing = false;
  /** Empty fields he asked for. They go away again if he leaves them empty. */
  private wanted = new Set<string>();
  private readonly listeners = new Set<() => void>();

  subscribe = (listener: () => void): (() => void) => {
    this.listeners.add(listener);
    return () => this.listeners.delete(listener);
  };

  wants = (id: string, field: string): boolean => this.wanted.has(`${id}:${field}`);

  want(id: string, field: string): void {
    this.wanted.add(`${id}:${field}`);
    this.changed();
  }

  unwant(id: string, field: string): void {
    if (this.wanted.delete(`${id}:${field}`)) this.changed();
  }

  openAlternates(beatId: string | null): void {
    this.alternatesFor = beatId;
    this.changed();
  }

  /** A second press on the same button shuts it. */
  openMenu(menu: MenuTarget | null): void {
    this.menu = menu?.anchor === this.menu?.anchor ? null : menu;
    this.changed();
  }

  openReplace(open: boolean): void {
    this.isReplacing = open;
    this.changed();
  }

  private changed(): void {
    for (const notify of [...this.listeners]) notify();
  }
}

export type ScriptTools = {
  projectId: string;
  ui: ScriptUi;
  keys: ScriptKeys;
  root: React.RefObject<HTMLElement | null>;
  onKeyDown: (event: React.KeyboardEvent<HTMLTextAreaElement>) => void;
  onPaste: (event: React.ClipboardEvent<HTMLTextAreaElement>) => void;
};

export const ScriptContext = createContext<ScriptTools | null>(null);

export function useScript(): ScriptTools {
  const tools = use(ScriptContext);
  if (!tools) throw new Error("A script field needs a ScriptSurface above it.");
  return tools;
}

export function useScriptUi<T extends string | boolean | null>(select: (ui: ScriptUi) => T): T {
  const { ui } = useScript();
  return useSyncExternalStore(ui.subscribe, () => select(ui));
}
