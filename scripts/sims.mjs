#!/usr/bin/env node
// Runs the simulations: random orders of what can happen, with crashes, against the real code.
//
//   node scripts/sims.mjs [server] [web] [--runs 60] [--seed 7]     both, unless one is named
//
// Each runs with a seed that never changes and one that is new every time, and prints both. Then every planted bug
// has to be found, because a simulation that finds nothing may be one that looks at nothing. Up to four planted bugs
// run at the same time, each on its own, and are printed in order. A failure prints the one command that does it again.
// `docs/simulations.md` says how to read a failure and run it again.
import { spawn } from "node:child_process";
import { randomInt } from "node:crypto";
import { createReadStream, createWriteStream, mkdtempSync, rmSync } from "node:fs";
import { once } from "node:events";
import { availableParallelism, tmpdir } from "node:os";
import { StringDecoder } from "node:string_decoder";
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

/** The first characters of each line `tear` prints, for `see`. Lines can be long, so no more is kept. */
const LINE_START = 512;

/**
 * Runs `tear test` with its progress and errors on this terminal. Its report goes to `out`, and `see` gets the start
 * of each of its lines.
 */
function tear(args, out, see) {
  return new Promise((resolve, reject) => {
    const child = spawn(process.execPath, [join(repo, "apps/web/node_modules/@anomaly/tear/bin/tear.mjs"), "test", ...args], { cwd: repo, stdio: ["ignore", "pipe", "inherit"] });
    const text = new StringDecoder("utf8");
    let line = "";
    child.stdout.on("data", (chunk) => {
      const parts = text.write(chunk).split("\n");
      for (const part of parts.slice(0, -1)) {
        see((line + part).slice(0, LINE_START));
        line = "";
      }
      line = (line + parts.at(-1)).slice(0, LINE_START);
    });
    child.stdout.pipe(out, { end: false });
    child.on("error", reject);
    child.on("close", (status) => {
      if (line) see(line);
      resolve(status);
    });
  });
}

/** One argument as the shell reads it. */
const quote = (arg) => (/^[\w./:=@%+-]+$/.test(arg) ? arg : `'${arg.replaceAll("'", `'\\''`)}'`);

/** The command that does exactly this again, and nothing else. */
const again = (args) => `npx --prefix apps/web tear test ${args.map(quote).join(" ")}`;

/** Runs `job` on each of `items`, no more than four at a time, and keeps their order. */
async function eachAtOnce(items, job) {
  const results = [];
  let next = 0;
  const worker = async () => {
    while (next < items.length) {
      const index = next++;
      results[index] = await job(items[index]);
    }
  };
  await Promise.all(Array.from({ length: Math.min(items.length, 4, availableParallelism()) }, worker));
  return results;
}

/** Copies a whole file to stderr, a piece at a time. */
async function tell(path) {
  for await (const chunk of createReadStream(path)) {
    if (!process.stderr.write(chunk)) await once(process.stderr, "drain");
  }
}

/** Each planted bug's report waits here until it is known whether it is needed. */
const reports = mkdtempSync(join(tmpdir(), "alm-sims-"));
const problems = [];
try {
  console.log(`Seeds: ${FIXED} every time, and ${random} this time.`);
  for (const name of positionals.length > 0 ? positionals : Object.keys(SIMS)) {
    const { target, bugs, runs } = SIMS[name];
    for (const seed of new Set([String(FIXED), random])) {
      console.log(`\n${name}, seed ${seed}`);
      const args = [target, "--fixed", "--seed", seed, "--runs", values.runs ?? String(runs)];
      const failed = new Set();
      const status = await tear(args, process.stdout, (line) => {
        const [, test] = /^FAIL test ([\w-]+) /.exec(line) ?? [];
        if (test) failed.add(test);
      });
      if (status === 0) continue;
      const commands = failed.size > 0 ? [...failed].map((test) => again([...args, "--test", test])) : [again(args)];
      problems.push({ text: `${name} failed with the seed ${seed}. A replay above does a failed trial again in seconds. To run the same trials again, which a coverage failure needs:\n${commands.map((command) => `  ${command}`).join("\n")}` });
    }
    console.log(`\n${name}, planted bugs`);
    const found = await eachAtOnce(bugs, async ([test, bug, promise]) => {
      const args = [target, "--test", test, "--bug-name", bug, "--seed", String(FIXED), "--runs", String(BUG_RUNS)];
      const report = join(reports, `${name}-${test}-${bug}.txt`);
      const out = createWriteStream(report);
      let broken = "nothing";
      let steps = "?";
      const status = await tear(args, out, (line) => {
        if (broken === "nothing") broken = /failed: assert:([\w-]+)/.exec(line)?.[1] ?? broken;
        if (steps === "?") steps = /failed at step (\d+)/.exec(line)?.[1] ?? steps;
      });
      await new Promise((resolve, reject) => out.on("error", reject).end(resolve));
      const isFound = status === 1 && (promise instanceof RegExp ? promise.test(broken) : broken === promise);
      return { line: `  ${isFound ? "found" : "MISSED"}  ${bug} in ${test}: ${broken}, in ${steps} steps`, problem: isFound ? undefined : { text: `${name} did not find the planted bug ${bug}, which has to break ${promise}. To run it again:\n  ${again(args)}\nWhat it said:`, report } };
    });
    for (const { line, problem } of found) {
      console.log(line);
      if (problem) problems.push(problem);
    }
  }
  for (const { text, report } of problems) {
    console.error(`\n${text}`);
    if (report) await tell(report);
  }
} finally {
  rmSync(reports, { recursive: true, force: true });
}
// Not `process.exit`, which can cut off what is still on its way to a pipe.
process.exitCode = problems.length > 0 ? 1 : 0;
