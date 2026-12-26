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
import { finished } from "node:stream/promises";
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
      ["spending", "forget-refusal", "turned-down-needs-a-new-yes"],
      ["leases", "any-lease", "stale-lease-writes-nothing"],
      ["leases", "late-word", "stale-lease-writes-nothing"],
    ],
  },
  web: {
    target: "apps/web/src/store/outbox.tear.ts",
    runs: 600,
    bugs: [
      ["outbox", "wipe-on-restore", /^(typed-words-survive|both-see-the-same)$/],
      ["outbox", "drop-the-journal", "typed-words-survive"],
      ["outbox", "last-cut-wins", /^(typed-words-survive|cut-merge-keeps-both)$/],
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

/** The first characters of each line `tear` prints, for `see`. Lines can be long, so no more is kept. */
const LINE_START = 512;

/**
 * Runs `tear test` with its progress and errors on this terminal. Its report goes to `out`, and `see` gets the start
 * of each of its lines. Pass `out` as soon as it is made, so that an error opening or writing it is caught here. Then
 * the rest of the report is read and dropped, `tear` runs to its end, and `error` says what went wrong.
 */
function tear(args, out, see) {
  return new Promise((resolve) => {
    let error;
    const child = spawn(process.execPath, [join(repo, "apps/web/node_modules/@anomaly/tear/bin/tear.mjs"), "test", ...args], { cwd: repo, stdio: ["ignore", "pipe", "inherit"] });
    const onError = (lost) => {
      error ??= lost;
      child.stdout.unpipe(out);
      child.stdout.resume();
    };
    out.on("error", onError);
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
    child.on("error", (failed) => resolve({ status: null, error: failed }));
    child.on("close", (status) => {
      out.off("error", onError);
      if (line) see(line);
      resolve({ status, error });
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
  try {
    for await (const chunk of createReadStream(path)) {
      if (!process.stderr.write(chunk)) await once(process.stderr, "drain");
    }
  } catch (error) {
    console.error(`(It could not be read: ${error.message})`);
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
      const { status, error } = await tear(args, process.stdout, (line) => {
        const [, test] = /^FAIL test ([\w-]+) /.exec(line) ?? [];
        if (test) failed.add(test);
      });
      if (error) problems.push({ text: `${name} with the seed ${seed} could not be run or printed: ${error.message}` });
      if (status === 0) continue;
      const commands = failed.size > 0 ? [...failed].map((test) => again([...args, "--test", test])) : [again(args)];
      problems.push({ text: `${name} failed with the seed ${seed}. A replay above does a failed trial again in seconds. To run the same trials again, which a coverage failure needs:\n${commands.map((command) => `  ${command}`).join("\n")}` });
    }
    console.log(`\n${name}, planted bugs`);
    const found = await eachAtOnce(bugs, async ([test, bug, promise]) => {
      const args = [target, "--test", test, "--bug-name", bug, "--seed", String(FIXED), "--runs", String(BUG_RUNS)];
      const report = join(reports, `${name}-${test}-${bug}.txt`);
      let broken = "nothing";
      let steps = "?";
      const out = createWriteStream(report);
      const run = await tear(args, out, (line) => {
        if (broken === "nothing") broken = /failed: assert:([\w-]+)/.exec(line)?.[1] ?? broken;
        if (steps === "?") steps = /failed at step (\d+)/.exec(line)?.[1] ?? steps;
      });
      const error = await finished(out.end()).then(() => run.error, (lost) => run.error ?? lost);
      const isFound = run.status === 1 && (promise instanceof RegExp ? promise.test(broken) : broken === promise);
      const lost = error && { text: `${name} could not run the planted bug ${bug}, or keep what it said: ${error.message}` };
      return { line: `  ${isFound ? "found" : "MISSED"}  ${bug} in ${test}: ${broken}, in ${steps} steps`, lost, problem: isFound ? undefined : { text: `${name} did not find the planted bug ${bug}, which has to break ${promise}. To run it again:\n  ${again(args)}\nWhat it said:`, report } };
    });
    for (const { line, lost, problem } of found) {
      console.log(line);
      if (lost) problems.push(lost);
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
