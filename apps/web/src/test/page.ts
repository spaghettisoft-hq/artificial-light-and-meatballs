import { cleanup, configure, getConfig } from "@testing-library/react";
import { afterEach } from "vitest";

// Each look that finds nothing would print the whole page into an error that nobody reads. On a busy
// machine that took more time than the app had. The last one, which does get read, still has the page.
const withPage = getConfig().getElementError;
const isWaiting = () => "_disableExpensiveErrorDiagnostics" in getConfig() && Reflect.get(getConfig(), "_disableExpensiveErrorDiagnostics") === true;

/** What a test that shows a page needs from jsdom and Testing Library. */
export function setUpPage(patience: number) {
  configure({
    asyncUtilTimeout: patience,
    getElementError: (message, container) => (isWaiting() ? new Error(message ?? "") : withPage(message, container)),
  });

  // jsdom has no media queries or popovers. These say "no preference" and "just an element".
  window.matchMedia ??= (media: string) =>
    Object.assign(new EventTarget(), {
      matches: false,
      media,
      onchange: null,
      addListener: () => undefined,
      removeListener: () => undefined,
    });

  afterEach(cleanup);
  Element.prototype.scrollIntoView ??= () => undefined;

  // Browsers say when something happened on the clock of `performance.now()`. jsdom counts from 1970, and the
  // two clocks drift, so only how long ago it was is taken from there.
  const happened = Object.getOwnPropertyDescriptor(Event.prototype, "timeStamp")?.get;
  if (happened) Object.defineProperty(Event.prototype, "timeStamp", { configurable: true, get(this: Event) {
    return performance.now() - (Date.now() - Number(happened.call(this)));
  } });
}
