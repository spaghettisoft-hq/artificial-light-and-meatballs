// The worker under the app that started it. They talk in JSON lines: the app on the worker's input, the worker on its
// output, and logs go to the error output. README.md has the whole of it.
import type { ChildProcess } from "node:child_process";
import { createInterface } from "node:readline";
import { isGroupLeft, killTree, watchPrograms } from "../../../engines/process.ts";
import { SecretPipe, type SecretQuestion, useSecrets } from "./providers/secrets.ts";

type Message = { type: "hello"; pid: number } | { type: "group"; pid: number; state: "started" | "stopped" } | SecretQuestion;
type Work = (providers: undefined, told: AbortSignal) => Promise<void>;

/** How often to look whether a group is gone whose first program has ended. */
const LOOK_MS = 100;

/** Only loaded once it is needed, so that nothing at all has happened before the app has a hold of this process. */
const worker = async (): Promise<Work> => (await import("./start.ts")).main;

/**
 * Says hello, waits for `start`, and then runs the worker until `stop`. When the input closes instead, the app is gone,
 * and so is everything here. `load` gives the work to do, which only a test changes.
 */
export async function supervise(load: () => Promise<Work> = worker): Promise<void> {
  const write = process.stdout.write.bind(process.stdout);
  const say = (message: Message): void => void write(`${JSON.stringify(message)}\n`);
  // Whatever anybody prints would end up between the messages.
  process.stdout.write = process.stderr.write.bind(process.stderr);
  // The app takes both along when it dies. The input says so, and that is what counts.
  for (const stream of [process.stdout, process.stderr]) stream.on("error", () => undefined);

  const started = Promise.withResolvers<void>();
  const stopping = new AbortController();
  let hasStarted = false;
  const keys = new SecretPipe(say);
  useSecrets(keys);
  const input = createInterface({ input: process.stdin });
  input.on("line", (line) => {
    const message = read(line);
    const type = message?.type;
    if (type === "start") {
      hasStarted = true;
      started.resolve();
    } else if (type === "stop") {
      if (!hasStarted) process.exit(0);
      stopping.abort();
    } else if (type === "secret" && message) {
      // Nobody waits any more for one that comes too late.
      keys.hear(message);
    } else console.error("The worker was told something it doesn't know.");
  });
  let isLeaving = false;
  const gone = (): void => {
    keys.close();
    // After `stop` nothing else is to come, and a job that is being paid for still gets its time to finish.
    if (isLeaving || stopping.signal.aborted) return;
    isLeaving = true;
    void leave();
  };
  input.once("close", gone);
  // A broken pipe means the same as a closed one. The reader passes the error on as its own, and nobody listening there would be a crash.
  for (const source of [input, process.stdin]) source.on("error", gone);

  const running = watch(say);
  say({ type: "hello", pid: process.pid });
  await started.promise;
  const work = await load();
  await work(undefined, stopping.signal);

  async function leave(): Promise<void> {
    // First of all, so that no slot takes another job while this one waits below.
    stopping.abort();
    const killing = kill(running);
    // `kill` has already sent the signals. Waiting would only give jobs time to start something new. Windows has to ask a program for it.
    if (process.platform === "win32") await killing;
    process.exit(0);
  }
}

/** Keeps every program that runs, and tells the app about each group. However the worker ends, they end with it. */
function watch(say: (message: Message) => void): ReadonlySet<ChildProcess> {
  const running = new Set<ChildProcess>();
  watchPrograms((child, isGroup) => {
    const { pid } = child;
    if (!pid) return;
    running.add(child);
    if (isGroup) say({ type: "group", pid, state: "started" });
    const look = (): void => {
      // It may have left others behind, and they are still ours.
      if (isGroup && isGroupLeft(pid)) return void setTimeout(look, LOOK_MS).unref();
      running.delete(child);
      if (isGroup) say({ type: "group", pid, state: "stopped" });
    };
    child.once("exit", look);
  });
  process.once("exit", () => void kill(running));
  return running;
}

const kill = (programs: ReadonlySet<ChildProcess>): Promise<unknown> => Promise.all([...programs].map((child) => killTree(child, { graceMs: 0 })));

function read(line: string): { type?: unknown; id?: unknown; value?: unknown } | undefined {
  try {
    const message: unknown = JSON.parse(line);
    return typeof message === "object" && message !== null ? message : undefined;
  } catch {
    return undefined;
  }
}
