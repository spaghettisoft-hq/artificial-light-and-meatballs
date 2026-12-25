import type { ProviderCap, SecretsStatus } from "../protocol/settings";
import { type Api, RequestError } from "./api";

type Options = {
  api: Api;
  onChange: () => void;
  /** Says why something didn’t hold. */
  onProblem: (words: string) => void;
};

/** What the page knows about how each provider is connected. An API key goes through here once and is never kept. */
export type Connections = { secrets: SecretsStatus | null; caps: readonly ProviderCap[]; /** Why nobody can say which keys are there, such as a locked keychain. */ trouble: string | null };

const UNKNOWN: Connections = { secrets: null, caps: [], trouble: null };

/** The API keys that are there, and what may be spent with them. Only Settings asks, because the keychain may ask the director to unlock it. */
export class StudioProviders {
  private readonly options: Options;
  private shown = UNKNOWN;
  private watchers = 0;
  private asked = 0;

  constructor(options: Options) {
    this.options = options;
  }

  /** The same object until something changes. */
  get now(): Connections {
    return this.shown;
  }

  /** Keeps it fresh for as long as somebody looks at it. */
  watch(): () => void {
    this.watchers += 1;
    void this.load();
    return () => {
      this.watchers -= 1;
    };
  }

  /** The studio says when there may be something new. */
  heard(): void {
    if (this.watchers > 0) void this.load();
  }

  async load(): Promise<void> {
    const ask = ++this.asked;
    const [secrets, caps] = await Promise.allSettled([this.options.api.secrets(), this.options.api.caps()]);
    if (ask !== this.asked) return;
    const why = secrets.status === "rejected" && secrets.reason instanceof RequestError && secrets.reason.status !== 404 ? secrets.reason.message : null;
    // Without an answer what was known stays.
    this.show({
      secrets: secrets.status === "fulfilled" ? secrets.value : why === null ? this.shown.secrets : null,
      caps: caps.status === "fulfilled" ? caps.value : this.shown.caps,
      trouble: why,
    });
  }

  /** Says whether it holds. */
  connect(slot: string, key: string): Promise<boolean> {
    return this.send(async () => this.show({ ...this.shown, secrets: await this.options.api.putSecret(slot, key), trouble: null }));
  }

  disconnect(slot: string): Promise<boolean> {
    return this.send(async () => this.show({ ...this.shown, secrets: await this.options.api.removeSecret(slot), trouble: null }));
  }

  setCap(provider: string, capHundredths: number | null): Promise<boolean> {
    return this.send(async () => {
      const cap = await this.options.api.setCap(provider, capHundredths);
      this.show({ ...this.shown, caps: this.shown.caps.map((each) => (each.provider === provider ? cap : each)) });
    });
  }

  private async send(call: () => Promise<void>): Promise<boolean> {
    // Whatever was asked before knows nothing of this.
    this.asked += 1;
    try {
      await call();
      return true;
    } catch (error) {
      this.options.onProblem(error instanceof RequestError ? error.message : "The studio can’t be reached, so that didn’t change. Try it again in a moment.");
      void this.load();
      return false;
    }
  }

  private show(next: Connections): void {
    this.shown = next;
    this.options.onChange();
  }
}
