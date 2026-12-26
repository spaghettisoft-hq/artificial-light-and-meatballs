#!/usr/bin/env node
// Runs the simulations: random orders of what can happen, with crashes, against the real code.
//
//   node scripts/sims.mjs [server] [web] [--runs 60] [--seed 7]     both, unless one is named
//
// Each runs with a seed that never changes and one that is new every time, and prints both. Then every planted bug
// has to be found, because a simulation that finds nothing may be one that looks at nothing.
// `docs/simulations.md` says how to read a failure and run it again.
import { spawnSync } from "node:child_process";
import { randomInt } from "node:crypto";
import { fileURLToPath } from "node:url";
import { join } from "node:path";
import { parseArgs } from "node:util";

const repo = fileURLToPath(new URL("..", import.meta.url));
const FIXED = 20_261_224;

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
      ["outbox", "last-shot-wins", "shot-and-clip-both-stay"],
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

function tear(args, options = {}) {
  const { status, stdout, error } = spawnSync(process.execPath, [join(repo, "apps/web/node_modules/@anomaly/tear/bin/tear.mjs"), "test", ...args], { cwd: repo, encoding: "utf8", maxBuffer: 2 ** 28, ...options });
  if (error) throw error;
  return { status, said: stdout ?? "" };
}

const problems = [];
console.log(`Seeds: ${FIXED} every time, and ${random} this time.`);
for (const name of positionals.length > 0 ? positionals : Object.keys(SIMS)) {
  const { target, bugs, runs } = SIMS[name];
  for (const seed of new Set([String(FIXED), random])) {
    console.log(`\n${name}, seed ${seed}`);
    const { status } = tear([target, "--fixed", "--seed", seed, "--runs", values.runs ?? String(runs)], { stdio: ["ignore", "inherit", "inherit"] });
    if (status !== 0) problems.push(`${name} failed with the seed ${seed}. Run it again with: node scripts/sims.mjs ${name} --seed ${seed}`);
  }
  console.log(`\n${name}, planted bugs`);
  for (const [test, bug, promise] of bugs) {
    const { status, said } = tear([target, "--test", test, "--bug-name", bug, "--seed", String(FIXED), "--runs", "400"], { stdio: ["ignore", "pipe", "inherit"] });
    const [, broken = "nothing"] = /failed: assert:([\w-]+)/.exec(said) ?? [];
    const [, steps = "?"] = /failed at step (\d+)/.exec(said) ?? [];
    const isFound = status === 1 && (promise instanceof RegExp ? promise.test(broken) : broken === promise);
    console.log(`  ${isFound ? "found" : "MISSED"}  ${bug} in ${test}: ${broken}, in ${steps} steps`);
    if (!isFound) problems.push(`${name} did not find the planted bug ${bug}: ${said}`);
  }
}
for (const problem of problems) console.error(`\n${problem}`);
process.exit(problems.length > 0 ? 1 : 0);
