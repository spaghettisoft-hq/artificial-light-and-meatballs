// A worker under an app, as `secrets.test.ts` starts it. Its work is to ask for a key and to start a program, and to
// say what each of them got to see, without ever saying the key.
import "../src/resolve.ts";
import { startChild } from "../src/agents/child.ts";
import { secrets } from "../src/providers/secrets.ts";
import { supervise } from "../src/supervise.ts";

const LOOK = "console.log(JSON.stringify({ env: process.env, args: process.argv }))";

await supervise(async () => async (_, told) => {
  const [slot = "", ...others] = (process.env.PROBE_SLOTS ?? "").split(",");
  const [key, ...rest] = await Promise.all([slot, ...others].map((one) => secrets.get(one)));
  let seen: unknown;
  await using child = startChild({ command: process.execPath, args: ["-e", LOOK], folder: process.cwd(), signal: new AbortController().signal });
  child.endInput();
  for await (const line of child.lines) seen = line;
  await child.closed;
  const has = (what: unknown): boolean => key !== undefined && JSON.stringify(what).includes(key);
  console.error(JSON.stringify({
    probe: { letters: key?.length, others: rest.map((one) => one ?? null), mine: has([process.env, process.argv]), theirs: has(seen), childRan: typeof seen === "object" },
  }));
  await secrets.get("late").catch((error: Error) => console.error(error.message));
  if (!told.aborted) await new Promise((resolve) => told.addEventListener("abort", resolve, { once: true }));
  process.exit(0);
});
