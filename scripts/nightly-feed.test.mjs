import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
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

  /** A job without its comments, because those may name anything. */
  const codeOf = (name) => jobs[name].replace(/^ *#.*\n/gm, "");

  it("gives the updater's key to one step, which asks what started it, and no other secret to anybody", () => {
    assert.deepEqual(trueFor(GUARD), ["tag", "scheduled", "nightly"]);
    assert.deepEqual(Object.keys(jobs), ["check", "build", "sign", "publish-stable", "publish-nightly"]);
    const code = workflow.replace(/^ *#.*\n/gm, "");
    // In any spelling, such as `secrets['X']`, `toJSON(secrets)` or `secrets: inherit`.
    assert.equal(code.match(/\bsecrets\b/gi).length, 2);
    const step = jobs.sign.split(/^ {6}(?=- )/m).find((each) => each.startsWith("- name: Sign every update\n"));
    assert.deepEqual(step.match(/^ {10}[A-Z_]+: .*$/gm), [
      `          TAURI_SIGNING_PRIVATE_KEY: \${{ ${GUARD} && secrets.TAURI_SIGNING_PRIVATE_KEY || needs.check.outputs.throwaway-key }}`,
      `          TAURI_SIGNING_PRIVATE_KEY_PASSWORD: \${{ ${GUARD} && secrets.TAURI_SIGNING_PRIVATE_KEY_PASSWORD || '' }}`,
    ]);
    assert.doesNotMatch(code, /APPLE_|AZURE_/);
  });

  it("builds without any secret, and signs where nothing from elsewhere runs", () => {
    assert.doesNotMatch(codeOf("build"), /secrets|environment:|TAURI_SIGNING|github\.token|\.sig\b/);
    assert.match(jobs.sign, /^ {4}environment: \$\{\{ needs\.check\.outputs\.is-release == 'true' && 'signing' \|\| 'dry-run' \}\}$/m);
    for (const name of Object.keys(jobs).filter((each) => each !== "build")) assert.doesNotMatch(codeOf(name), /\b(?:npm|npx|cargo|rustup|yarn|pnpm|node_modules|curl|wget|chmod)\b/, name);
    // Only GitHub's own actions beside the key, each at one commit.
    const actions = codeOf("sign").match(/uses: .*/g);
    assert.deepEqual(actions.map((line) => /^uses: (actions\/[\w-]+)@[0-9a-f]{40} # v/.exec(line)?.[1]), ["actions/checkout", "actions/setup-node", "actions/download-artifact", "actions/upload-artifact"]);
    const scripts = codeOf("sign").match(/\bnode \S+/g);
    assert.deepEqual([...new Set(scripts)], ["node scripts/sign-update.mjs", "node apps/desktop/scripts/check-update.mjs", "node packaging/aur/render.mjs"]);
    // Tauri would want the key itself.
    assert.doesNotMatch(readFileSync(new URL("../apps/desktop/src-tauri/tauri.release.conf.json", import.meta.url), "utf8"), /createUpdaterArtifacts/);
  });

  it("publishes a tag in one job and a nightly build in the other, and nothing else", () => {
    const conditionOf = (job) => /^ {4}if: (?:>-\n)?((?:.*\n)(?: {6}.*\n)*)/m.exec(job)[1];
    assert.deepEqual(trueFor(conditionOf(jobs["publish-stable"]).trim()), ["tag"]);
    assert.deepEqual(trueFor(conditionOf(jobs["publish-nightly"]).trim().replaceAll("\n", " ")), ["scheduled", "nightly"]);
    assert.match(jobs["publish-stable"], /^ {4}environment: release$/m);
    assert.match(jobs["publish-nightly"], /^ {4}environment: nightly$/m);
    assert.match(jobs["publish-stable"], /gh release create "\$tag" --draft --verify-tag /);
    assert.match(jobs["publish-nightly"], /gh release create "\$tag" --draft --prerelease --target "\$COMMIT" /);
    for (const name of ["publish-stable", "publish-nightly"]) {
      // GitHub never lets a release change that is out, and the Mac app isn't signed yet.
      assert.doesNotMatch(jobs[name], /--draft=|--latest|nightly-feed\.mjs|gh release edit/, name);
      // Nor may it lose a draft that somebody has signed since.
      assert.doesNotMatch(jobs[name], /\bdelete\b|--clobber|gh release upload|--method|-X\b/, name);
      assert.equal(jobs[name].match(/gh release create/g).length, 1, name);
      // A lookup that failed is no answer, and never the same as finding nothing.
      const leave = scriptOf(name, "name: Leave a draft");
      assert.doesNotMatch(leave, /\|\| *(?:true|:)|2> *\/dev\/null|set \+e|gh release view/, name);
      assert.match(leave, /gh api --paginate "repos\/\$GH_REPO\/releases\?per_page=100"/, name);
    }
    // Nothing else in here does it either.
    assert.doesNotMatch(workflow, /--draft=false|gh release (?:delete|edit|upload)|node scripts\/nightly-feed\.mjs/);
    for (const name of ["publish-stable", "publish-nightly"]) assert.match(jobs[name], /^ {4}needs: \[check, sign\]$/m);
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

  it("leaves a draft of a Stable or Beta release, and never touches one that is there", { skip: process.platform === "win32" || spawnSync("jq", ["--version"]).status !== 0 }, (t) => {
    const { folder, run } = repository(t);
    const leave = scriptOf("publish-stable", "name: Leave a draft");
    const asked = join(folder, "asked");
    const programs = {
      // The filter is real.
      gh: `last() { for one; do :; done; printf '%s' "$one"; }
case "$*" in
  "api repos/o/r/commits/v1.2.3 --jq .sha") echo "$TAGGED" ;;
  "api --paginate repos/o/r/releases?per_page=100 --jq "*) [ "$RELEASES" != broken ] && printf '%s' "$RELEASES" | jq --raw-output "$(last "$@")" ;;
  "api "*) exit 1 ;;
  *) echo "$*" >> "${asked}" ;;
esac`,
      sha256sum: '[ "$*" = "--check --strict SHA256SUMS" ]',
    };
    for (const [name, text] of Object.entries(programs)) writeFileSync(join(folder, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
    mkdirSync(join(folder, "release/assets"), { recursive: true });
    writeFileSync(join(folder, "release/assets/a.deb"), "");
    const make = (channel, { releases = [], tagged = ONE } = {}) => {
      writeFileSync(asked, "");
      const { status, stdout } = run(leave, { PATH: `${folder}:${process.env.PATH}`, GH_REPO: "o/r", VERSION: "1.2.3", COMMIT: ONE, CHANNEL: channel, RELEASES: typeof releases === "string" ? releases : JSON.stringify(releases), TAGGED: tagged });
      return [status, stdout, readFileSync(asked, "utf8")];
    };
    const created = (more) => `release create v1.2.3 --draft --verify-tag ${more}--title ALM 1.2.3 --notes-file release/notes.md release/assets/a.deb\n`;
    const release = (draft, tag_name = "v1.2.3") => ({ draft, tag_name });
    assert.deepEqual(make("stable"), [0, "", created("")]);
    assert.deepEqual(make("stable", { releases: [release(false, "v1.2.2"), release(true, "v1.2.30"), release(true, "v1.2.3-beta.1")] }), [0, "", created("")]);
    assert.deepEqual(make("beta"), [0, "", created("--prerelease ")]);
    assert.match(readFileSync(join(folder, "summary"), "utf8"), /^doppler run -p alm -c prd -- node scripts\/sign-mac-release\.mjs "v1\.2\.3"$/m);
    for (const [channel, options, why] of [
      ["stable", { releases: [release(false, "v1.2.2"), release(true)] }, /^::error::A draft for v1\.2\.3 already exists\. Delete it yourself/],
      ["beta", { releases: [release(true), release(true)] }, /^::error::A draft for v1\.2\.3 already exists/],
      ["stable", { releases: [release(false)] }, /is out already/],
      ["stable", { releases: [release(true), release(false)] }, /is out already/],
      // Without an answer nobody knows whether there is one.
      ["stable", { releases: "broken" }, /^$/],
      ["beta", { releases: "broken" }, /^$/],
      ["stable", { releases: "null" }, /^$/],
      ["stable", { tagged: TWO }, /is another commit now/],
      ["nightly", {}, /makes no draft/],
    ]) {
      const [status, said, did] = make(channel, options);
      assert.notEqual(status, 0);
      assert.equal(did, "");
      assert.match(said, why);
    }
  });

  it("leaves a draft of a nightly build, one for each commit, and never touches one that is there", { skip: process.platform === "win32" || spawnSync("jq", ["--version"]).status !== 0 }, (t) => {
    const { folder, run } = repository(t);
    const leave = scriptOf("publish-nightly", "name: Leave a draft");
    const [version, asked, summary] = ["1.2.4-nightly.20261225.42", join(folder, "asked"), join(folder, "summary")];
    const programs = {
      // The filters are real.
      gh: `last() { for one; do :; done; printf '%s' "$one"; }
case "$*" in
  "api repos/o/r/git/matching-refs/tags/v${version} --jq "*) printf '%s' "$TAGS" | jq --raw-output "$(last "$@")" ;;
  "api --paginate repos/o/r/releases?per_page=100 --jq "*) [ "$RELEASES" != broken ] && printf '%s' "$RELEASES" | jq --raw-output "$(last "$@")" ;;
  "api "*) exit 1 ;;
  *) echo "$*" >> "${asked}" ;;
esac`,
      sha256sum: '[ "$*" = "--check --strict SHA256SUMS" ] && [ -z "$BROKEN" ]',
    };
    for (const [name, text] of Object.entries(programs)) writeFileSync(join(folder, name), `#!/bin/sh\n${text}\n`, { mode: 0o755 });
    mkdirSync(join(folder, "release/assets"), { recursive: true });
    writeFileSync(join(folder, "release/assets/a.deb"), "");
    const make = ({ channel = "nightly", tags = [], releases = [], broken = "" } = {}) => {
      for (const file of [asked, summary]) writeFileSync(file, "");
      const { status, stdout } = run(leave, { PATH: `${folder}:${process.env.PATH}`, GH_REPO: "o/r", VERSION: version, COMMIT: ONE, CHANNEL: channel, TAGS: JSON.stringify(tags), RELEASES: typeof releases === "string" ? releases : JSON.stringify(releases), BROKEN: broken });
      return { status, stdout, did: readFileSync(asked, "utf8"), summary: readFileSync(summary, "utf8") };
    };
    const created = `release create v${version} --draft --prerelease --target ${ONE} --title ALM ${version} --notes-file release/notes.md release/assets/a.deb\n`;
    const tag = (name, sha) => ({ ref: `refs/tags/${name}`, object: { sha } });
    const release = (tag_name, more) => ({ draft: true, target_commitish: ONE, tag_name, ...more });
    const older = "v1.2.4-nightly.20261224.41";

    for (const clean of [
      {},
      { tags: [tag(`v${version}`, ONE), tag(`v${version}0`, TWO)] },
      // Another commit, one that is out, and other kinds of drafts.
      { releases: [release(older, { target_commitish: TWO }), release(older, { draft: false }), release("v1.2.3"), release("v1.2.4-beta.1"), release(`${older}-x`), release(`x${older}`), release(older, { target_commitish: "main" })] },
    ]) {
      const { status, stdout, did, summary: said } = make(clean);
      assert.deepEqual([status, stdout, did], [0, "", created]);
      assert.match(said, /^doppler run -p alm -c prd -- node scripts\/sign-mac-release\.mjs "v1\.2\.4-nightly\.20261225\.42" --publish$/m);
    }

    for (const [there, names] of [[[older], older], [[older, "v1.2.4-nightly.20261223.40"], `${older}, v1.2.4-nightly.20261223.40`]]) {
      const { status, stdout, did, summary: said } = make({ releases: [release("v1.2.3"), ...there.map((name) => release(name))] });
      const notice = `::notice::A nightly draft (${names}) for this commit already exists, so no duplicate draft was created.`;
      assert.deepEqual([status, stdout, did, said], [0, notice, "", `${notice}\n`]);
    }

    for (const [options, why] of [
      [{ releases: [release(`v${version}`, { draft: false })] }, /^::error::v1\.2\.4-nightly\.20261225\.42 is already published\.$/],
      [{ releases: [release(older), release(`v${version}`), release(`v${version}`, { draft: false })] }, /is already published\.$/],
      // Whatever commit it is for.
      [{ releases: [release(older), release(`v${version}`, { target_commitish: TWO })] }, /^::error::A draft for/],
      [{ releases: [release(`v${version}`)] }, /^::error::A draft for v1\.2\.4-nightly\.20261225\.42 already exists\. Delete it yourself if you mean to replace it, so a locally signed draft is never overwritten\.$/],
      [{ tags: [tag(`v${version}`, TWO)] }, /is another commit already/],
      [{ channel: "stable" }, /makes no draft for stable/],
      [{ broken: "yes" }, /^$/],
      // Without an answer nobody knows whether there is one.
      [{ releases: "broken" }, /^$/],
      [{ releases: "null" }, /^$/],
    ]) {
      const { status, stdout, did } = make(options);
      assert.notEqual(status, 0, JSON.stringify(options));
      assert.equal(did, "", JSON.stringify(options));
      assert.match(stdout, why);
    }
  });

  it("makes a draft of no nightly build that is older than what Nightly has", { skip: process.platform === "win32" }, (t) => {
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
    assert.ok(job.indexOf("Check that nothing newer is out") < job.indexOf("- name: Leave a draft"));
    assert.match(job, /fetch-depth: 0\n/);
  });
});
