#!/usr/bin/env node
// Runs the simulations: random orders of what can happen, with crashes, against the real code.
//
//   node scripts/sims.mjs [server] [web] [--runs 60] [--seed 7]     both, unless one is named
//
// Each runs with a seed that never changes and one that is new every time, and prints both. Then every planted bug
// has to be found, because a simulation that finds nothing may be one that looks at nothing. The planted bugs run
// at the same time, each on its own, and are printed in order. A failure prints the one command that does it again.
// `docs/simulations.md` says how to read a failure and run it again.
import { spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { availableParallelism } from "node:os";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { parseArgs } from "node:util";

const repo = fileURLToPath(new URL("..", import.meta.url));
const FIXED = 20_261_224;
const BUG_RUNS = 400;

/** What each planted bug has to break. The names are in `apps/api/sim/src/lab.rs` and `outbox.tear.ts`. */
const SIMS = {
  server: {
    target: "apps/api/sim",
    runs: 60,
    bugs: [
      ["recovery", "drop-wal", "acked-survives-kill"],
      ["recovery", "skip-freeze", "restore-freezes-money"],
      ["spending", "skip-freeze", "restore-freezes-money"],
      ["spending", "submit-twice", "sent-at-most-once"],
      ["spending", "forget-sent", "restore-leaves-unknown"],
      ["spending", "forget-calls", "metered-within-cap"],
      ["spending", "forget-who-called", "metered-sent-once"],
      ["spending", "keep-cap", "restore-freezes-money"],
      ["spending", "keep-calls", "restore-leaves-unknown"],
      ["spending", "forget-metered", "an-older-file-is-noticed"],
      ["spending", "let-outside-in", "local-work-never-buys"],
      ["spending", "bill-local-work", "local-work-never-buys"],
      ["leases", "any-lease", "stale-lease-writes-nothing"],
      ["leases", "late-word", "stale-lease-writes-nothing"],
    ],
  },
  web: {
    target: "apps/web/src/store/outbox.tear.ts",
    runs: 600,
    bugs: [
      ["outbox", "wipe-on-restore", /typed-words-survive|both-see-the-same/],
      ["outbox", "drop-the-journal", "typed-words-survive"],
      ["outbox", "last-cut-wins", /typed-words-survive|cut-merge-keeps-both/],
      ["outbox", "new-id-on-resend", "change-lands-once"],
      ["outbox", "deleted-is-deleted", "typed-words-survive"],
    ],
  },
};

const { values, positionals } = parseArgs({ allowPositionals: true, options: { runs: { type: "string" }, seed: { type: "string" } } });
const unknown = positionals.filter((name) => !(name in SIMS));
if (unknown.length > 0) {
  console.error(`There is no simulation called ${unknown.join(" or ")}. There are ${Object.keys(SIMS).join(" and ")}.`);
  process.exit(2);
}
const random = values.seed ?? String(randomInt(2 ** 47));

/** Runs `tear test` with its report piped, and its progress and errors on this terminal. */
function tear(args) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(repo, "apps/web/node_modules/@anomaly/tear/bin/tear.mjs"), "test", ...args], { cwd: repo, stdio: ["ignore", "pipe", "inherit"] });
    let said = "";
    child.stdout.setEncoding("utf8").on("data", (chunk) => (said += chunk));
    child.on("error", reject);
    child.on("close", (status) => resolve({ status, said }));
  });
}

/** The command that does exactly this again, and nothing else. */
const again = (args) => `npx --prefix apps/web tear test ${args.join(" ")}`;

/** Runs `job` on each of `items`, a few at a time, and keeps their order. */
async function eachAtOnce(items, job) {
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await job(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(items.length, availableParallelism()) }, worker));
  return results;
}

const problems = [];
console.log(`Seeds: ${FIXED} every time, and ${random} this time.`);
for (const name of positionals.length > 0 ? positionals : Object.keys(SIMS)) {
  const { target, bugs, runs } = SIMS[name];
  for (const seed of new Set([String(FIXED), random])) {
    console.log(`\n${name}, seed ${seed}`);
    const args = [target, "--fixed", "--seed", seed, "--runs", values.runs ?? String(runs)];
    const { status, said } = await tear(args);
    process.stdout.write(said);
    if (status === 0) continue;
    const failed = [...said.matchAll(/^FAIL test (\S+) /gm)].map(([, test]) => test);
    const commands = failed.length > 0 ? failed.map((test) => again([...args, "--test", test])) : [again(args)];
    problems.push(`${name} failed with the seed ${seed}. A replay above does a failed trial again in seconds. To run the same trials again, which a coverage failure needs:\n${commands.map((command) => `  ${command}`).join("\n")}`);
  }
  console.log(`\n${name}, planted bugs`);
  const found = await eachAtOnce(bugs, async ([test, bug, promise]) => {
    const args = [target, "--test", test, "--bug-name", bug, "--seed", String(FIXED), "--runs", String(BUG_RUNS)];
    const { status, said } = await tear(args);
    const [, broken = "nothing"] = /failed: assert:([\w-]+)/.exec(said) ?? [];
    const [, steps = "?"] = /failed at step (\d+)/.exec(said) ?? [];
    const isFound = status === 1 && (promise instanceof RegExp ? promise.test(broken) : broken === promise);
    return { line: `  ${isFound ? "found" : "MISSED"}  ${bug} in ${test}: ${broken}, in ${steps} steps`, problem: isFound ? undefined : `${name} did not find the planted bug ${bug}, which has to break ${promise}: ${said}\nTo run it again:\n  ${again(args)}` };
  });
  for (const { line, problem } of found) {
    console.log(line);
    if (problem) problems.push(problem);
  }
}
for (const problem of problems) console.error(`\n${problem}`);
process.exit(problems.length > 0 ? 1 : 0);
