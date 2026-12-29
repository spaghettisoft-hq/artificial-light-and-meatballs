import { type Settings, type SettingsResponse, settings, settingsResponse } from "../protocol/settings";
import { type Api, RequestError } from "./api";

const DEFAULTS: Settings = settings.parse({});

type Options = {
  api: Api;
  /** The name this device keeps the last answer under, so that his key and his choices are there before the studio is. */
  key: string;
  onChange: () => void;
  /** Says why his choice didn’t hold. */
  onProblem: (words: string) => void;
};

/** The one set of settings. A choice shows at once and goes out at once. One that doesn't arrive goes back, and says so. */
export class StudioSettings {
  private known: SettingsResponse | null;
  /** On its way to the studio. */
  private going: Partial<Settings> = {};
  /** Chosen since, so it goes next. */
  private next: Partial<Settings> = {};
  private sending = false;
  private asked = 0;
  /** What this device remembers may be older than what the studio has. */
  private hasAnswered = false;
  private shown: Settings;

  constructor(private readonly options: Options) {
    this.known = readKept(options.key);
    this.shown = this.known?.settings ?? DEFAULTS;
  }

  /** What counts, with his latest choice in it. The same object until something changes. */
  get now(): Settings {
    return this.shown;
  }

  /** What the studio itself has, without a choice that is on its way. Nothing until it has answered this page. */
  get told(): Settings | null {
    return this.hasAnswered ? (this.known?.settings ?? null) : null;
  }

  get models(): SettingsResponse["models"] {
    return this.known?.models ?? NONE;
  }

  /** How much of each subscription is used, by the provider's id. */
  get allowances(): SettingsResponse["allowances"] {
    return this.known?.allowances ?? NOTHING_USED;
  }

  /** Reads them again. An answer from before a choice of his says nothing about that choice, so it is left out. */
  async load(): Promise<void> {
    const ask = ++this.asked;
    const answer = await this.options.api.settings().catch((error: unknown) => (isTooOld(error) ? "none" : null));
    if (!answer || ask !== this.asked || this.sending) return;
    // It works by the defaults, whatever this device remembers of a newer one.
    this.known = answer === "none" ? null : answer;
    this.hasAnswered = true;
    this.show();
  }

  change(change: Partial<Settings>): void {
    this.next = { ...this.next, ...change };
    this.show();
    if (!this.sending) void this.send();
  }

  private async send(): Promise<void> {
    this.sending = true;
    while (Object.keys(this.next).length > 0) {
      this.going = this.next;
      this.next = {};
      try {
        this.known = await this.options.api.changeSettings(this.going);
        this.hasAnswered = true;
      } catch (error) {
        // The studio says why in a sentence. Without an answer nobody does.
        this.options.onProblem(isTooOld(error) ? "The studio went back to an older version that has no settings, so that didn’t change." : error instanceof RequestError ? error.message : "The studio can’t be reached, so that didn’t change. Try it again in a moment.");
        // What he chose since goes with it, because it may have been about this one.
        this.next = {};
      }
      this.going = {};
      this.show();
    }
    this.sending = false;
    // Whatever another device changed meanwhile. It also says whether a choice without an answer arrived after all.
    await this.load();
  }

  private show(): void {
    this.shown = { ...(this.known?.settings ?? DEFAULTS), ...this.going, ...this.next };
    if (this.known) keep(this.options.key, this.known);
    this.options.onChange();
  }
}

/** After a rollback the studio has never heard of settings. */
const isTooOld = (error: unknown): boolean => error instanceof RequestError && error.status === 404;

const NONE: SettingsResponse["models"] = [];
const NOTHING_USED: SettingsResponse["allowances"] = {};

function readKept(key: string): SettingsResponse | null {
  try {
    return settingsResponse.safeParse(JSON.parse(localStorage.getItem(key) ?? "null")).data ?? null;
  } catch {
    return null;
  }
}

function keep(key: string, answer: SettingsResponse): void {
  try {
    localStorage.setItem(key, JSON.stringify(answer));
  } catch {
    // Then the next start asks the studio first.
  }
}
