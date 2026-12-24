/** What the room should be looking at. */
export type Showing = {
  /** The slide, by its line or its scene, so an edit on the way does not matter. */
  click: string;
  black: boolean;
  /** When it came up, as `Date.now()`. A window that opens later joins in the middle. */
  at: number;
};

type Message =
  | ({ type: "show" } & Showing)
  /** The audience's window is here, and says whether its sound is on. */
  | { type: "here"; hasSound: boolean }
  | { type: "gone" }
  | { type: "anyone" };

/** An answer takes a few milliseconds. Without one, that window has gone. */
const ANSWER_MS = 1500;

/**
 * Ties the presenter's window to the audience's. Either may have the keyboard, so either may move the
 * talk. Each works alone, so closing or reloading one never stops the other.
 */
export class TalkLink {
  /** Undefined while there is no window for the audience. */
  audience: { hasSound: boolean } | undefined;
  onShow: ((showing: Showing) => void) | undefined;
  onAudience: (() => void) | undefined;
  /** The presenter answers a window that has just opened. */
  onAsk: (() => void) | undefined;

  private readonly channel: BroadcastChannel;
  private waiting: ReturnType<typeof setTimeout> | undefined;
  private isClosed = false;

  constructor(
    projectId: string,
    /** Set in the audience's window. It says whether that window has its sound on. */
    private readonly hasSound?: () => boolean,
  ) {
    this.channel = new BroadcastChannel(`alm.talk.${projectId}`);
    this.channel.onmessage = ({ data }: MessageEvent<Message>) => this.hear(data);
    this.send({ type: "anyone" });
    this.sayHere();
    if (hasSound) addEventListener("pagehide", this.leave);
  }

  show(showing: Showing): void {
    this.send({ type: "show", ...showing });
    if (!this.audience) return;
    clearTimeout(this.waiting);
    this.waiting = setTimeout(() => this.setAudience(undefined), ANSWER_MS);
  }

  /** Call it when the sound comes on. */
  sayHere(): void {
    if (this.hasSound) this.send({ type: "here", hasSound: this.hasSound() });
  }

  close(): void {
    if (this.isClosed) return;
    this.leave();
    this.isClosed = true;
    removeEventListener("pagehide", this.leave);
    clearTimeout(this.waiting);
    this.channel.close();
  }

  private readonly leave = (): void => {
    if (this.hasSound) this.send({ type: "gone" });
  };

  private hear(message: Message): void {
    if (message.type === "show") {
      this.onShow?.(message);
      this.sayHere();
    } else if (message.type === "anyone") {
      this.sayHere();
      this.onAsk?.();
    } else if (!this.hasSound) {
      clearTimeout(this.waiting);
      this.setAudience(message.type === "here" ? { hasSound: message.hasSound } : undefined);
    }
  }

  private setAudience(audience: { hasSound: boolean } | undefined): void {
    if (audience?.hasSound === this.audience?.hasSound) return;
    this.audience = audience;
    this.onAudience?.();
  }

  private send(message: Message): void {
    if (!this.isClosed) this.channel.postMessage(message);
  }
}
