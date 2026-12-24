import { test as base, type Browser, type Page, silence } from "../../test/browser";

export { expect, type Page } from "../../test/browser";

/** Opening an empty page takes well under a second. Longer than this, it never will. */
const OPEN_MS = 12_000;
const TRIES = 3;

/**
 * Gives every test a browser of its own, and names the two things here that are flaky.
 *
 * STALL: a WebKit that has just started sometimes never opens its first page. A plain text
 * page did it in 2 of 327 launches, so it has nothing to do with ALM. It is tried again.
 *
 * FREEZE: WebKit 27.2 sometimes stops for good while it decodes sound and loads videos. Raw
 * pages with no ALM code did it in 9 of 1,128 loads, and ours in 1 of 1,182. `visit` says so
 * by name, and the test is tried again.
 */
export const test = base.extend({
  page: async ({ playwright, browserName, baseURL, viewport, hasTouch, deviceScaleFactor }, use, info) => {
    let opened: { browser: Browser; page: Page } | undefined;
    for (let attempt = 1; !opened && attempt <= TRIES; attempt++) {
      const browser = await playwright[browserName].launch();
      const page = await soon(
        browser
          .newContext({
            viewport,
            hasTouch: hasTouch ?? false,
            ...(baseURL && { baseURL }),
            ...(deviceScaleFactor && { deviceScaleFactor }),
          })
          .then(silence)
          .then((context) => context.newPage()),
      );
      if (page) opened = { browser, page };
      else {
        console.log(`WEBKIT STALL opening a page, attempt ${attempt}, before: ${info.title}`);
        void browser.close().catch(() => undefined);
      }
    }
    if (!opened) throw new Error("The browser would not open a page.");
    await use(opened.page);
    await soon(opened.browser.close());
  },
});

/**
 * Opens an address and waits until the page answers and `ready` is true. A page that stops
 * answering is the WebKit freeze above, so it says so by name instead of timing out.
 */
export async function visit(page: Page, url: string, ready: () => boolean): Promise<void> {
  const opened = await soon(page.goto(url).then(() => page.waitForFunction(ready)));
  if (opened) return;
  const answers = await Promise.race([
    page.evaluate(() => true).catch(() => false),
    new Promise<false>((done) => setTimeout(() => done(false), 3000)),
  ]);
  if (answers) throw new Error(`${url} never became ready.`);
  console.log(`WEBKIT FREEZE loading ${url}`);
  throw new Error("WebKit froze while loading sound and video. See browser.ts.");
}

function soon<T>(work: Promise<T>): Promise<T | undefined> {
  let timer: ReturnType<typeof setTimeout>;
  const late = new Promise<undefined>((done) => {
    timer = setTimeout(() => done(undefined), OPEN_MS);
  });
  return Promise.race([work, late]).finally(() => clearTimeout(timer));
}
