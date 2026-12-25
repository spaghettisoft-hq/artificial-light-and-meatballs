// Loaded into a real worker before anything else by `m3-e2e.test.ts`. It leads every address of a provider to a fake on
// this machine, and lets nothing else out. What it says about a call that has no fake makes that test fail.
import { LOOPBACK } from "../src/providers/types.ts";

const fakes = Object.entries(JSON.parse(process.env.ALM_TEST_OUTSIDE ?? "{}") as Record<string, string>);
const real = globalThis.fetch;

globalThis.fetch = (input, init) => {
  const address = input instanceof Request ? input.url : String(input);
  const fake = fakes.find(([base]) => address.startsWith(base));
  if (fake) return real(address.replace(...fake), init);
  if (LOOPBACK.has(new URL(address).hostname)) return real(input, init);
  console.error(`WENT OUTSIDE: ${new URL(address).origin}`);
  return Promise.reject(new TypeError("fetch failed"));
};
