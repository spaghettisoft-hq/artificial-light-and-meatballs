import { type ToolsChoice, type ToolSelection, type ToolsOrder, type ToolsState } from "../protocol/tools";
import { type Api, RequestError } from "./api";

type Options = {
  api: Api;
  /** The name this device remembers under that local voices are off, so that nobody asks for one before the studio has answered. */
  key: string;
  onChange: () => void;
  onProblem: (words: string) => void;
};

/** The programs and models on the studio's computer. A choice shows at once, and goes back if it doesn't arrive. */
export class StudioTools {
  private readonly options: Options;
  private known: ToolsState | null = null;
  /** Whether local voices were off the last time, until the studio answers. */
  private wasSilent: boolean;
  /** Chosen here, and on its way. */
  private going: Partial<ToolSelection> = {};
  private onTheirWay = 0;
  private last: Promise<unknown> = Promise.resolve();
  private asked = 0;
  private answered = 0;
  private shown: ToolsState | null = null;

  constructor(options: Options) {
    this.options = options;
    this.wasSilent = isKept(options.key);
  }

  /** Nothing until the studio has answered once. The same object until something changes. */
  get now(): ToolsState | null {
    return this.shown;
  }

  /** Whether this computer is to say lines in a scratch voice. It is, unless somebody turned that off. */
  get speaks(): boolean {
    return this.shown ? this.shown.selection.tts !== "none" : !this.wasSilent;
  }

  /** Reads them again. The studio says when there is something new. */
  async load(): Promise<void> {
    const ask = ++this.asked;
    try {
      this.take(ask, await this.options.api.tools());
    } catch (error) {
      // A studio from before it had any goes by its own voices, whatever this device remembers of a newer one.
      if (error instanceof RequestError && error.status === 404) this.take(ask, null);
    }
  }

  /** Says whether it holds. It downloads nothing. */
  async choose(choice: ToolsChoice): Promise<boolean> {
    this.going = { ...this.going, ...selectionIn(choice) };
    this.onTheirWay += 1;
    this.show();
    // In the order they were chosen, or the wrong one could stay.
    const sent = this.last.then(() => this.send(() => this.options.api.chooseTools(choice)));
    this.last = sent;
    const holds = await sent;
    this.onTheirWay -= 1;
    if (this.onTheirWay === 0) this.going = {};
    this.show();
    return holds;
  }

  install(order: ToolsOrder): Promise<boolean> {
    return this.send(() => this.options.api.installTools(order));
  }

  /** Stops one install, or all of them. What has come so far is kept for the next try. */
  cancel(id?: string): Promise<boolean> {
    return this.send(() => this.options.api.cancelTools(id));
  }

  private async send(call: () => Promise<ToolsState>): Promise<boolean> {
    const ask = ++this.asked;
    try {
      this.take(ask, await call());
      return true;
    } catch (error) {
      this.options.onProblem(error instanceof RequestError ? error.message : "The studio can’t be reached, so that didn’t change. Try it again in a moment.");
      // It may have arrived after all.
      void this.load();
      return false;
    }
  }

  /** While something downloads there is an answer several times a second. One that was overtaken says nothing new. */
  private take(ask: number, answer: ToolsState | null): void {
    if (ask < this.answered) return;
    this.answered = ask;
    this.known = answer;
    const isSilent = answer?.selection.tts === "none";
    if (isSilent !== this.wasSilent) keep(this.options.key, isSilent);
    this.wasSilent = isSilent;
    this.show();
  }

  private show(): void {
    this.shown = this.known && { ...this.known, selection: { ...this.known.selection, ...this.going } };
    this.options.onChange();
  }
}

function selectionIn(choice: ToolsChoice): Partial<ToolSelection> {
  if (!("preset" in choice)) return choice;
  const both = choice.preset === "skip" ? "none" : "recommended";
  return { tts: both, stt: both };
}

function isKept(key: string): boolean {
  try {
    return localStorage.getItem(key) !== null;
  } catch {
    return false;
  }
}

function keep(key: string, isSilent: boolean): void {
  try {
    if (isSilent) localStorage.setItem(key, "off");
    else localStorage.removeItem(key);
  } catch {
    // Then the next start asks the studio first.
  }
}
