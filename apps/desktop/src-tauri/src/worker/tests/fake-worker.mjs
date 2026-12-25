// A worker for tests that does nothing but talk to the app. `FAKE` says how it behaves, and it writes down in the file
// `NOTES` all that happens to it. The real one is apps/worker/src/supervise.ts.
import { spawn } from "node:child_process";
import { appendFileSync } from "node:fs";
import { createInterface } from "node:readline";

const { FAKE, NOTES, BEATS, ASKS } = process.env;
const note = (what) => appendFileSync(NOTES, `${what}\n`);
const say = (message) => process.stdout.write(`${JSON.stringify(message)}\n`);
const sleep = (ms) => new Promise((done) => setTimeout(done, ms));

const answered = Promise.withResolvers();

function secret(line) {
  note(line);
  answered.resolve();
}

/** Asks the app what the test says, one line each. */
const ask = () => void process.stdout.write(`${ASKS}\n`);

/** A program that would go on for good, in a group of its own. It shows that it lives by writing to a file. */
function startChild() {
  const beat = `process.on("SIGTERM", () => {}); setInterval(() => require("node:fs").appendFileSync(process.env.BEATS, "."), 10)`;
  const child = spawn(process.execPath, ["-e", beat], { detached: true, stdio: "ignore", env: { ...process.env, BEATS } });
  say({ type: "group", pid: child.pid, state: "started" });
}

async function start() {
  note("start");
  if (FAKE === "crash") process.exit(3);
  if (FAKE === "crash with a child") {
    startChild();
    await sleep(300);
    process.kill(process.pid, "SIGKILL");
  }
  if (FAKE === "never ends") startChild();
  if (FAKE === "asks" || FAKE === "asks and waits") ask();
  if (FAKE === "asks and never listens") {
    input.pause();
    process.stdin.pause();
    ask();
    // With nothing to listen to, Node would end.
    setInterval(() => {}, 1000);
  }
}

async function stop() {
  note("stop");
  if (FAKE === "never ends") return;
  if (FAKE === "asks and waits") await answered.promise;
  await sleep(400);
  note("finished");
  process.exit(0);
}

note(`arguments ${process.argv.slice(2).join(" ")}`);
if (FAKE === "never ends") process.on("SIGTERM", () => note("asked to end"));
const input = createInterface({ input: process.stdin });
input.on("line", (line) => {
  // Two lines in one, or half of one, end it here.
  const { type } = JSON.parse(line);
  void { start, stop, secret }[type](line);
});
input.on("close", () => note("the app is gone"));
// Whatever the app says too early is written down before this.
await sleep(200);
note("hello");
if (FAKE === "asks too early") ask();
if (FAKE === "says nothing") await new Promise(() => setInterval(() => {}, 1000));
console.error("a line for the log");
process.stdout.write("this is no JSON\n");
say({ type: "hello", pid: FAKE === "is another program" ? 1 : process.pid });
