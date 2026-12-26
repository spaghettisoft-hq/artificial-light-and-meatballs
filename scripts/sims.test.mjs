import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { copyFileSync, mkdirSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test } from "node:test";

// Exercise the CLI, pipes and report files in a disposable tree. Only tear's output is scripted here.
// The sims job runs the real models, including the planted bugs, on every change to this script.
function run(t, scenario) {
  const root = mkdtempSync(join(tmpdir(), "alm-sims-test-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  const bin = join(root, "apps/web/node_modules/@anomaly/tear/bin");
  const temp = join(root, "temp");
  mkdirSync(bin, { recursive: true });
  mkdirSync(temp);
  mkdirSync(join(root, "scripts"));
  copyFileSync(new URL("./sims.mjs", import.meta.url), join(root, "scripts/sims.mjs"));
  writeFileSync(join(bin, "tear.mjs"), `
    import { mkdirSync, readdirSync } from "node:fs";
    import { join } from "node:path";
    const { SCENARIO } = process.env;
    const args = process.argv.slice(2);
    const value = (flag) => args[args.indexOf(flag) + 1];
    if (!args.includes("--bug-name")) {
      if (value("--seed") === "73" && SCENARIO === "coverage") {
        console.log("FAIL test outbox (outbox.tear.ts) — coverage not met");
        process.exitCode = 1;
      }
      if (value("--seed") === "73" && SCENARIO === "crash") process.kill(process.pid, "SIGKILL");
      if (value("--seed") === "73" && SCENARIO === "write") {
        // A directory in place of the file makes opening it fail even when the test runs as root.
        mkdirSync(join("temp", readdirSync("temp")[0], "web-outbox-drop-the-journal.txt"));
      }
    } else {
      const bug = value("--bug-name");
      const failures = {
        "wipe-on-restore": "both-see-the-same",
        "drop-the-journal": "typed-words-survive",
        "last-cut-wins": "cut-merge-keeps-both",
        "last-shot-wins": "shot-and-clip-both-stay",
        "new-id-on-resend": "change-lands-once",
        "deleted-is-deleted": "typed-words-survive",
      };
      if (SCENARIO === "wrong") failures["wipe-on-restore"] = "both-see-the-same-other";
      if (bug === "drop-the-journal" && SCENARIO === "miss") {
        console.log("PASS test outbox (no counterexample)");
      } else {
        console.log("failed: assert:" + failures[bug] + " (assert)");
        process.exitCode = 1;
      }
    }
  `);
  const result = spawnSync(process.execPath, ["scripts/sims.mjs", "web", "--seed", "73", "--runs", "17"], {
    cwd: root, encoding: "utf8", timeout: 30_000,
    env: { ...process.env, TMPDIR: temp, TEMP: temp, TMP: temp, SCENARIO: scenario },
  });
  assert.ifError(result.error);
  assert.deepEqual(readdirSync(temp), []);
  assert.equal(result.status, scenario === "pass" ? 0 : 1, result.stderr);
  return result;
}

test("accepts the expected failures of the planted bugs", (t) => {
  assert.match(run(t, "pass").stdout, /found +drop-the-journal/);
});

test("a coverage miss prints the exact test, seed and trial count", (t) => {
  assert.match(run(t, "coverage").stderr, /npx --prefix apps\/web tear test apps\/web\/src\/store\/outbox\.tear\.ts --fixed --seed 73 --runs 17 --test outbox\n/);
});

test("a missed bug prints its report and its own rerun command", (t) => {
  const { stderr } = run(t, "miss");
  assert.match(stderr, /--test outbox --bug-name drop-the-journal --seed 20261224 --runs 400/);
  assert.match(stderr, /PASS test outbox \(no counterexample\)/);
});

test("an assertion with a similar name does not count as finding the bug", (t) => {
  assert.match(run(t, "wrong").stdout, /MISSED +wipe-on-restore/);
});

test("a child that dies without a report fails the seed", (t) => {
  assert.match(run(t, "crash").stderr, /web failed with the seed 73/);
});

test("losing a report fails even if the right assertion broke", (t) => {
  const { stdout, stderr } = run(t, "write");
  assert.match(stdout, /found +drop-the-journal/);
  assert.match(stderr, /could not run the planted bug drop-the-journal, or keep what it said/);
});
