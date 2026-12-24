import "fake-indexeddb/auto";
import { cleanup, configure, getConfig } from "@testing-library/react";
import { afterEach, vi } from "vitest";

// Wait for the app, however busy the machine is. Something that never comes still fails. A test that
// sets a time of its own only gives up sooner, and then fails on a busy machine.
const PATIENCE = 20_000;
// Each look that finds nothing would print the whole page into an error that nobody reads. On a busy
// machine that took more time than the app had. The last one, which does get read, still has the page.
const withPage = getConfig().getElementError;
const isWaiting = () => "_disableExpensiveErrorDiagnostics" in getConfig() && Reflect.get(getConfig(), "_disableExpensiveErrorDiagnostics") === true;
configure({
  asyncUtilTimeout: PATIENCE,
  getElementError: (message, container) => (isWaiting() ? new Error(message ?? "") : withPage(message, container)),
});
const waitFor = vi.waitFor;
vi.waitFor = (check, options) => waitFor(check, typeof options === "number" ? options : { timeout: PATIENCE, ...options });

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
