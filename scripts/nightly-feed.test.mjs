import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { publishFeed } from "./nightly-feed.mjs";

// A hook that runs this says where its own repository is.
for (const name of Object.keys(process.env)) if (/^(GIT_|GITHUB_)/.test(name)) delete process.env[name];

const [ONE, TWO, THREE] = ["1", "2", "3"].map((digit) => digit.repeat(40));
const feedOf = (version) => `${JSON.stringify({ version, pub_date: "2026-12-25T06:00:00Z", platforms: {} }, null, 2)}\n`;

/** An empty repository on this disk, in place of the one on GitHub. */
function remote(t) {
  const folder = mkdtempSync(join(tmpdir(), "alm-feed-test-"));
  t.after(() => rmSync(folder, { recursive: true, force: true }));
  const bare = join(folder, "remote.git");
  execFileSync("git", ["init", "--quiet", "--bare", bare]);
  const git = (...args) => execFileSync("git", ["-C", bare, ...args], { encoding: "utf8" });
  const release = (version) => {
    const file = join(folder, `${version}.json`);
    writeFileSync(file, feedOf(version));
    return file;
  };
  return {
    git,
    bare,
    release,
    publish: (version, commit, more) => publishFeed({ feed: release(version), commit, remote: bare, ...more }),
    feed: () => ({ json: git("show", "feeds:nightly.json"), commit: git("show", "feeds:nightly-commit.txt"), files: git("ls-tree", "-r", "--name-only", "feeds"), commits: Number(git("rev-list", "--count", "feeds")) }),
  };
}

describe("the nightly feed", () => {
  it("begins with a history of its own, and follows whatever is newer", (t) => {
    const { publish, feed } = remote(t);
    assert.match(publish("0.1.0", ONE), /has 0\.1\.0 now/);
    assert.deepEqual(feed(), { json: feedOf("0.1.0"), commit: `${ONE}\n`, files: "nightly-commit.txt\nnightly.json\n", commits: 1 });
    publish("0.1.1-nightly.20261225.42", TWO);
    assert.deepEqual(feed(), { json: feedOf("0.1.1-nightly.20261225.42"), commit: `${TWO}\n`, files: "nightly-commit.txt\nnightly.json\n", commits: 2 });
    // The next release and a beta come along here too.
    for (const version of ["0.1.1", "0.2.0-beta.1", "0.2.1-nightly.20261226.43"]) {
      publish(version, THREE);
      assert.equal(feed().json, feedOf(version));
    }
  });

  it("never goes back, and keeps the commit of what is there", (t) => {
    const { publish, feed } = remote(t);
    publish("0.2.1-nightly.20261225.42", ONE);
    const before = feed();
    for (const version of ["0.2.0", "0.2.0-beta.2", "0.2.1-nightly.20261225.9", "0.2.1-nightly.20261225.42"]) assert.match(publish(version, TWO), /keeps 0\.2\.1-nightly\.20261225\.42/);
    assert.deepEqual(feed(), before);
  });

  it("looks again when another release was faster", (t) => {
    const { publish, feed } = remote(t);
    // Both find no branch at all.
    let others = ["0.1.1-nightly.20261225.42", "0.1.1"];
    const meanwhile = () => others.length > 0 && publish(others.shift(), ONE);
    assert.match(publish("0.2.0-beta.1", TWO, { meanwhile }), /has 0\.2\.0-beta\.1 now/);
    assert.deepEqual([feed().json, feed().commit, feed().commits], [feedOf("0.2.0-beta.1"), `${TWO}\n`, 3]);
    others = ["0.3.0"];
    assert.match(publish("0.2.0", THREE, { meanwhile }), /keeps 0\.3\.0/);
    assert.equal(feed().json, feedOf("0.3.0"));
  });

  it("changes nothing for what is no version, no commit or no repository", (t) => {
    const { publish, git, release, bare } = remote(t);
    assert.throws(() => publish("latest", ONE), /not a version/);
    assert.throws(() => publish("0.1.0", "main"), /no commit/);
    assert.throws(() => publishFeed({ feed: release("0.1.0"), commit: ONE, remote: `${bare}-gone` }));
    assert.equal(git("branch", "--list"), "");
    const script = fileURLToPath(new URL("nightly-feed.mjs", import.meta.url));
    assert.equal(spawnSync(process.execPath, [script, release("0.1.0"), ONE]).status, 1);
    const { status, stdout } = spawnSync(process.execPath, [script, release("0.1.0"), ONE, bare], { encoding: "utf8" });
    assert.deepEqual([status, stdout], [0, "The nightly feed has 0.1.0 now.\n"]);
  });
});

describe("the release workflow", () => {
  const workflow = readFileSync(new URL("../.github/workflows/release.yml", import.meta.url), "utf8").replaceAll("\r\n", "\n");
  const jobs = Object.fromEntries(workflow.slice(workflow.indexOf("\njobs:\n")).split(/^ {2}(?=[\w-]+:$)/m).slice(1).map((job) => [job.slice(0, job.indexOf(":")), job]));
  const TAG = "(github.event_name == 'push' && startsWith(github.ref, 'refs/tags/v'))";
  const NIGHTLY = "((github.event_name == 'schedule' || (github.event_name == 'workflow_dispatch' && inputs.mode == 'nightly')) && github.ref == 'refs/heads/main')";
  const GUARD = `(${TAG} || ${NIGHTLY})`;
  const EVENTS = {
    tag: { event_name: "push", ref: "refs/tags/v1.2.3" },
    scheduled: { event_name: "schedule", ref: "refs/heads/main" },
    nightly: { event_name: "workflow_dispatch", ref: "refs/heads/main", mode: "nightly" },
    dry: { event_name: "workflow_dispatch", ref: "refs/heads/main", mode: "dry-run" },
    branch: { event_name: "workflow_dispatch", ref: "refs/heads/feat/x", mode: "nightly" },
    dryTag: { event_name: "workflow_dispatch", ref: "refs/tags/v1.2.3", mode: "dry-run" },
    push: { event_name: "push", ref: "refs/heads/main" },
  };
  /** Which of the events an expression of GitHub's is true for. */
  const trueFor = (expression) => {
    const ask = new Function("github", "inputs", "needs", "startsWith", `return ${expression.replaceAll("should-build", "shouldBuild").replaceAll("==", "===")}`);
    const needs = { check: { outputs: { shouldBuild: "true" } } };
    return Object.keys(EVENTS).filter((name) => ask(EVENTS[name], { mode: EVENTS[name].mode }, needs, (text, start) => text.startsWith(start)));
  };

  it("gives a secret only to a step that asks what started it", () => {
    assert.deepEqual(trueFor(GUARD), ["tag", "scheduled", "nightly"]);
    let secrets = 0;
    for (const [name, job] of Object.entries(jobs)) {
      const steps = job.split(/^ {6}- /m);
      for (const step of steps) {
        const isGuarded = step.match(/^ {8}if: (.*)$/m)?.[1].endsWith(` && ${GUARD}`);
        for (const line of step.split("\n").filter((each) => /\bsecrets\.[A-Z]/.test(each))) {
          secrets += 1;
          assert.equal(name, "build");
          assert.ok(isGuarded || line.includes(`\${{ ${GUARD} && secrets.`), line);
        }
      }
    }
    assert.equal(secrets, 15);
  });

  it("publishes a tag in one job and a nightly build in the other, and nothing else", () => {
    const conditionOf = (job) => /^ {4}if: (?:>-\n)?((?:.*\n)(?: {6}.*\n)*)/m.exec(job)[1];
    assert.deepEqual(trueFor(conditionOf(jobs["publish-stable"]).trim()), ["tag"]);
    assert.deepEqual(trueFor(conditionOf(jobs["publish-nightly"]).trim().replaceAll("\n", " ")), ["scheduled", "nightly"]);
    assert.match(jobs["publish-stable"], /^ {4}environment: release$/m);
    assert.match(jobs["publish-nightly"], /^ {4}environment: nightly$/m);
    assert.doesNotMatch(jobs["publish-nightly"], /--latest/);
    assert.deepEqual(Object.keys(jobs).filter((name) => jobs[name].includes("contents: write")), ["publish-stable", "publish-nightly"]);
  });

  const scriptOf = (job, start) => {
    const step = jobs[job].split(/^ {6}(?=- |#)/m).find((each) => each.startsWith(`- ${start}\n`));
    const text = step.slice(step.indexOf("run: |\n") + 7).replace(/^ {10}/gm, "");
    assert.doesNotMatch(text, /\$\{\{/);
    return text;
  };
  const script = scriptOf("check", "id: channel");

  /** An empty repository, and how to run a script in it. */
  const repository = (t) => {
    const folder = mkdtempSync(join(tmpdir(), "alm-channel-test-"));
    t.after(() => rmSync(folder, { recursive: true, force: true }));
    const git = (...args) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@example.com", ...args], { cwd: folder, encoding: "utf8" }).trim();
    git("init", "--quiet", "--initial-branch=main");
    const commit = (message = "x") => {
      git("commit", "--quiet", "--allow-empty", "--message", message);
      return git("rev-parse", "HEAD");
    };
    const feeds = (sha) => {
      const { stdout: blob } = spawnSync("git", ["hash-object", "-w", "--stdin"], { cwd: folder, input: `${sha}\n`, encoding: "utf8" });
      const { stdout: tree } = spawnSync("git", ["mktree"], { cwd: folder, input: `100644 blob ${blob.trim()}\tnightly-commit.txt\n`, encoding: "utf8" });
      git("update-ref", "refs/remotes/origin/feeds", git("commit-tree", tree.trim(), "-m", "x"));
    };
    const run = (text, more) => {
      const output = join(folder, "output");
      writeFileSync(output, "");
      const env = { ...process.env, GITHUB_OUTPUT: output, GITHUB_STEP_SUMMARY: join(folder, "summary"), ...more };
      const { status, stdout } = spawnSync("bash", ["-eo", "pipefail", "-c", text], { cwd: folder, env, encoding: "utf8" });
      return { status, stdout: stdout.trim(), said: Object.fromEntries(readFileSync(output, "utf8").trim().split("\n").map((line) => line.split("="))) };
    };
    return { folder, git, commit, feeds, run };
  };

  // The Bash of a Windows runner may be another one than GitHub's.
  it("chooses the channel, and builds nothing twice", { skip: process.platform === "win32" }, (t) => {
    const { git, commit, feeds, run } = repository(t);
    const choose = ({ event_name, ref, mode = "" }) => {
      const { status, stdout, said } = run(script, { GITHUB_EVENT_NAME: event_name, GITHUB_REF: ref, MODE: mode });
      return status === 0 ? [said.channel, said["is-release"], said["should-build"], said.commit] : stdout;
    };
    const first = commit();
    assert.deepEqual(choose(EVENTS.tag), ["stable", "true", "true", first]);
    assert.deepEqual(choose({ event_name: "push", ref: "refs/tags/v1.2.3-beta.4" }), ["beta", "true", "true", first]);
    for (const tag of ["v1.2.3-nightly.20261225.4", "v1.2.3-rc.1", "v1.2.3.4", "v1.2.x"]) assert.match(choose({ event_name: "push", ref: `refs/tags/${tag}` }), /^::error::Only a tag/, tag);
    assert.match(choose(EVENTS.push), /^::error::Only a tag/);
    for (const event of [EVENTS.dry, EVENTS.dryTag, { ...EVENTS.branch, mode: "dry-run" }]) assert.deepEqual(choose(event), ["dry-run", "false", "true", first]);
    for (const ref of [EVENTS.branch.ref, "refs/tags/v1.2.3", "refs/heads/main2"]) assert.equal(choose({ ...EVENTS.nightly, ref }), "::error::Nightly releases may only run on main.");
    assert.match(choose({ event_name: "pull_request", ref: "refs/heads/main" }), /^::error::Nobody knows/);

    // There is no feed yet, and then there is one.
    const [due, quiet] = [(sha) => ["nightly", "true", "true", sha], (sha) => ["nightly", "true", "false", sha]];
    assert.deepEqual(choose(EVENTS.scheduled), due(first));
    feeds(first);
    assert.deepEqual(choose(EVENTS.scheduled), quiet(first));
    assert.deepEqual(choose(EVENTS.nightly), due(first), "By hand it is built again.");
    const second = commit();
    assert.deepEqual(choose(EVENTS.scheduled), due(second));
    git("tag", "other");
    assert.deepEqual(choose(EVENTS.scheduled), due(second));
    git("tag", "v1.2.4");
    assert.deepEqual(choose(EVENTS.scheduled), quiet(second));
    const third = commit();
    assert.deepEqual(choose(EVENTS.scheduled), due(third));
  });

  it("builds a nightly only from what is newest on main now, and waits for CI", { skip: process.platform === "win32" }, (t) => {
    const { folder, git, commit, run } = repository(t);
    const [old, newest] = [commit(), commit()];
    git("update-ref", "refs/remotes/origin/main", newest);
    git("checkout", "--quiet", "--detach", old);
    const stray = commit("stray");
    // GitHub, as far as this goes. It writes down what it was asked.
    const asked = join(folder, "asked");
    writeFileSync(join(folder, "gh"), `#!/bin/sh
echo "$2" >> "${asked}"
case "$2" in
  repos/o/r/git/ref/heads/main) echo "$MAIN" ;;
  "repos/o/r/commits/$COMMIT/check-runs?check_name=ci-merge-gate&per_page=100") echo "$CI" ;;
  *) exit 1 ;;
esac
`, { mode: 0o755 });
    const ready = scriptOf("check", "id: ready");
    const check = (event, channel, sha, { ci = "success", main = newest, due = "true" } = {}) => {
      writeFileSync(asked, "");
      const env = { PATH: `${folder}:${process.env.PATH}`, GITHUB_EVENT_NAME: event, GITHUB_REPOSITORY: "o/r", CHANNEL: channel, COMMIT: sha, SHOULD_BUILD: due, MAIN: main, CI: ci };
      const { status, stdout, said } = run(ready, env);
      return [status, said["should-build"], stdout];
    };
    const manual = "workflow_dispatch";
    for (const event of ["schedule", manual]) {
      assert.deepEqual(check(event, "nightly", newest), [0, "true", ""]);
      // GitHub starts an old run again with its old commit, and CI passed on that one.
      const [status, build, said] = check(event, "nightly", old);
      assert.deepEqual([status, build], [1, undefined]);
      assert.match(said, /^::error::main has moved on/);
      // What this checkout takes for the newest may be old itself.
      assert.match(check(event, "nightly", newest, { main: "f".repeat(40) })[2], /^::error::main has moved on/);
      assert.equal(check(event, "nightly", newest, { main: "" })[0], 1);
    }
    for (const ci of ["", "null", "failure", "cancelled"]) {
      const [status, build, said] = check("schedule", "nightly", newest, { ci });
      assert.deepEqual([status, build], [0, "false"], "The daily build waits for the next day.");
      assert.match(said, /^::notice::ci-merge-gate has not passed/);
      for (const [event, channel] of [[manual, "nightly"], ["push", "stable"], ["push", "beta"]]) {
        const [failed, none, why] = check(event, channel, newest, { ci });
        assert.deepEqual([failed, none], [1, undefined], channel);
        assert.match(why, /^::error::ci-merge-gate has not passed/);
      }
    }
    // A tag may be on any commit of main, and only there.
    assert.deepEqual(check("push", "stable", old), [0, "true", ""]);
    assert.equal(check("push", "stable", stray)[2], "::error::This commit is not on main.");
    // Nobody asks GitHub when there is nothing to publish.
    for (const [event, channel, due] of [["schedule", "nightly", "false"], [manual, "dry-run", "true"]]) {
      assert.deepEqual(check(event, channel, stray, { due }), [0, due, ""]);
      assert.equal(readFileSync(asked, "utf8"), "");
    }
    // Everything after it goes by that answer.
    assert.match(jobs.check, /^ {6}should-build: \$\{\{ steps\.ready\.outputs\.should-build \}\}$/m);
    assert.equal(jobs.check.match(/if: steps\.ready\.outputs\.should-build == 'true'$/gm).length, 2);
    assert.doesNotMatch(jobs.check, /if: steps\.channel/);
  });

  it("publishes no nightly build that is older than what Nightly has", { skip: process.platform === "win32" }, (t) => {
    const { commit, feeds, run } = repository(t);
    const guard = scriptOf("publish-nightly", "name: Check that nothing newer is out");
    const [old, built, newer] = [commit(), commit(), commit()];
    const check = () => run(guard, { COMMIT: built });
    assert.equal(check().status, 0, "There is no feed yet.");
    for (const there of [old, built]) {
      feeds(there);
      assert.equal(check().status, 0);
    }
    feeds(newer);
    const { status, stdout } = check();
    assert.equal(status, 1);
    assert.match(stdout, /^::error::Copies on Nightly already have/);
    // It comes before anything is published, and has every branch to look at.
    const job = jobs["publish-nightly"];
    assert.ok(job.indexOf("Check that nothing newer is out") < job.indexOf("- name: Publish it"));
    assert.match(job, /fetch-depth: 0\n/);
  });
});
