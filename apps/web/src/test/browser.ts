import { test as base, type Browser, type BrowserContext, type Locator } from "@playwright/test";

export * from "@playwright/test";

/**
 * What every browser test uses in place of Playwright's own `test`. Tests run on the Macs people work
 * at. Playwright mutes Chromium by itself, and WebKit played the test tones out loud.
 */
export const test = base.extend<object, { browser: Browser }>({
  browser: [
    async ({ browser: first, playwright, browserName }, use) => {
      const { browser, spare } = await answering(first, () => playwright[browserName].launch(), browserName);
      const open = browser.newContext.bind(browser);
      browser.newContext = async (options) => silence(await open(options));
      await use(browser);
      // Playwright closes its own. One started here is ours to close.
      if (spare) await browser.close();
    },
    { scope: "worker" },
  ],
});

const PATIENCE_MS = 8000;
const TRIES = 3;

/**
 * A browser that opens a page. On these Macs one start of WebKit in a few dozen never does, with nothing of
 * ALM's in it, and it never recovers. A fresh one mostly works at once. So the first page is an empty one.
 */
export async function answering(first: Browser, launch: () => Promise<Browser>, name: string, patienceMs = PATIENCE_MS): Promise<{ browser: Browser; spare: boolean }> {
  let browser = first;
  for (let tries = 1; ; tries += 1) {
    if (await opensPage(browser, patienceMs)) return { browser, spare: browser !== first };
    // It may not answer this either, so nobody waits for it. Playwright closes its own.
    if (browser !== first) browser.close().catch(() => undefined);
    if (tries === TRIES) throw new Error(`${name} started ${TRIES} times and never opened an empty page. This is the browser on this Mac and not ALM. Run the tests again in a few minutes.`);
    browser = await launch();
  }
}

async function opensPage(browser: Browser, patienceMs: number): Promise<boolean> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const late = new Promise<false>((resolve) => (timer = setTimeout(resolve, patienceMs, false)));
  const opens = browser.newContext().then(async (context) => {
    await context.newPage();
    await context.close();
    return true;
  });
  // One that fails later, because the browser was closed under it, is no news.
  opens.catch(() => undefined);
  try {
    return await Promise.race([opens, late]);
  } finally {
    clearTimeout(timer);
  }
}

/** Keeps a context off the speakers. Anything that launches a browser of its own has to call it. */
export async function silence(context: BrowserContext): Promise<BrowserContext> {
  await context.addInitScript(hush);
  return context;
}

/**
 * Runs in the page before anything of ALM's. Everything goes on as it did: clocks run, meters move, and
 * `muted` and `volume` say what the app set. Only what leaves for the speakers is nothing.
 */
function hush(): void {
  type Wire = (this: AudioNode, to: AudioNode, ...ports: number[]) => AudioNode;
  const connect = AudioNode.prototype.connect as unknown as Wire;
  const { disconnect } = AudioNode.prototype;
  const gates = new WeakMap<BaseAudioContext, GainNode>();
  const gateOf = ({ context }: AudioNode): GainNode => {
    let gate = gates.get(context);
    if (!gate) {
      gate = new GainNode(context, { gain: 0 });
      connect.call(gate, context.destination);
      gates.set(context, gate);
    }
    return gate;
  };
  // An offline context renders into a buffer, and tests measure that.
  const isSpeakers = (to: unknown): to is AudioDestinationNode => to instanceof AudioDestinationNode && !(to.context instanceof OfflineAudioContext);
  const wire: Wire = function (to, ...ports) {
    if (!isSpeakers(to)) return connect.call(this, to, ...ports);
    connect.call(this, gateOf(to), ...ports);
    return to;
  };
  Object.assign(AudioNode.prototype, { connect: wire });
  AudioNode.prototype.disconnect = function (this: AudioNode, ...from: unknown[]) {
    const [to, ...ports] = from;
    (disconnect as (...all: unknown[]) => void).apply(this, isSpeakers(to) ? [gateOf(to), ...ports] : from);
  } as typeof disconnect;

  const media = HTMLMediaElement.prototype;
  const real = Object.getOwnPropertyDescriptor(media, "volume");
  const { play } = media;
  const asked = new WeakMap<HTMLMediaElement, number>();
  const shut = (element: HTMLMediaElement): void => real?.set?.call(element, 0);
  Object.defineProperty(media, "volume", {
    configurable: true,
    enumerable: true,
    get(this: HTMLMediaElement) {
      return asked.get(this) ?? 1;
    },
    set(this: HTMLMediaElement, volume: number) {
      if (!(volume >= 0 && volume <= 1)) real?.set?.call(this, volume);
      asked.set(this, volume);
      this.dispatchEvent(new Event("volumechange"));
    },
  });
  media.play = function () {
    shut(this);
    return play.call(this);
  };
  // One that plays by itself says so on its way there.
  for (const type of ["loadstart", "play"]) {
    document.addEventListener(type, ({ target }) => target instanceof HTMLMediaElement && shut(target), true);
  }
}

/** Whether Splicey, who waits in the corner, lies over it. */
export async function spliceyIsOn(it: Locator): Promise<boolean> {
  const [mark, box] = await Promise.all([it.page().getByRole("button", { name: "Call Splicey" }).boundingBox(), it.boundingBox()]);
  if (!mark || !box) throw new Error("One of them is not on the page.");
  return mark.x < box.x + box.width && box.x < mark.x + mark.width && mark.y < box.y + box.height && box.y < mark.y + mark.height;
}
