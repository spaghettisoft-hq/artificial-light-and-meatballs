import assert from "node:assert/strict";
import { execFileSync, spawnSync } from "node:child_process";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { after, describe, it } from "node:test";
import { fileURLToPath } from "node:url";
import { classifyEvent, classifyPaths, SCOPES } from "./ci-classify.mjs";

const script = fileURLToPath(new URL("ci-classify.mjs", import.meta.url));
const scopesOf = (...paths) => {
  const all = classifyPaths(paths);
  return SCOPES.filter((scope) => all[scope]);
};
const ALL = [...SCOPES];

describe("a changed path", () => {
  const cases = [
    [[], "docs/protocol.md", "README.md", "LICENSE", ".github/ISSUE_TEMPLATE/bug_report.yml", ".github/pull_request_template.md", ".github/CODEOWNERS", "brand/mark/c/lockup.svg", ".gitignore"],
    [["core", "server", "worker", "desktop"], "crates/core/src/lib.rs", "crates/protocol/src/lib.rs"],
    [["server", "worker", "desktop"], "apps/api/src/server.rs", "apps/api/migrations/0001_foundation.sql"],
    [["web", "worker", "desktop"], "apps/web/src/main.tsx", "apps/web/README.md"],
    [["web", "worker"], "apps/worker/src/main.ts", "engines/tool.ts", "engines/tools/catalog.ts"],
    [["core", "server", "desktop", "worker", "web"], "engines/tools/catalog.json"],
    [["worker"], "agents/writer.md"],
    [["core", "server", "web", "worker", "desktop"], "providers/registry.json", "providers/fal/adapter.json"],
    [["desktop"], "apps/desktop/src-tauri/src/main.rs", "brand/icons/ALM.icns"],
    [["server", "web"], "fixtures/film/gaps.json", "seed/demo/last-fork.storyboard.json"],
    [["core", "server", "worker", "desktop"], "Cargo.toml", "Cargo.lock", "clippy.toml", "rustfmt.toml", "deny.toml", "rust-toolchain.toml", ".cargo/config.toml"],
    [ALL, "scripts/dev-stack.mjs", ".github/workflows/ci-merge-gate.yml", "mise.toml", ".gitattributes", ".gitleaks.toml"],
  ];
  for (const [scopes, ...paths] of cases) {
    it(`runs ${scopes.join(", ") || "nothing but hygiene"} for ${paths[0]}`, () => {
      for (const path of paths) {
        assert.deepEqual(scopesOf(path), SCOPES.filter((scope) => scopes.includes(scope)), path);
        assert.deepEqual(classifyPaths([path]).unmapped, [], path);
      }
    });
  }

  it("runs everything when no rule knows it, also beside one that is known", () => {
    for (const path of ["new-folder/a.txt", "apps/phone/main.ts", ".github/dependabot.yml", ".agents/skills/use-alm/SKILL.md", "docs", "LICENSE/x", "xdocs/a.md", " docs/a.md"]) {
      assert.deepEqual(classifyPaths(["docs/a.md", path]), { core: true, server: true, web: true, worker: true, desktop: true, full: true, unmapped: [path] });
    }
  });

  it("adds up with others", () => {
    assert.deepEqual(scopesOf("docs/a.md", "agents/a.md", "apps/desktop/package.json"), ["worker", "desktop"]);
    assert.equal(classifyPaths(["crates/core/src/lib.rs", "apps/web/src/main.tsx"]).full, true);
  });

  it("is what narrows it, so no paths run everything", () => assert.deepEqual(scopesOf(), ALL));
});

describe("the workflow", () => {
  const workflow = readFileSync(new URL("../.github/workflows/ci-merge-gate.yml", import.meta.url), "utf8");

  it("has the gate wait for every job, and ask how each of them went", () => {
    const jobs = [...workflow.slice(workflow.indexOf("\njobs:")).matchAll(/^  ([\w-]+):$/gm)].map(([, name]) => name);
    const gate = jobs.pop();
    assert.equal(gate, "ci-merge-gate");
    const [, needs] = /^    needs: \[(.*)\]$/m.exec(workflow) ?? [];
    assert.deepEqual(needs?.split(", ").sort(), jobs.sort());
    const decision = workflow.slice(workflow.indexOf("jq --exit-status"));
    for (const job of jobs) assert.ok(decision.includes(`.${job}.result`), job);
  });

  it("saves no cache of a pull request", () => {
    const steps = workflow.split(/^      - /m).filter((step) => step.includes("actions/cache/save@"));
    assert.ok(steps.length > 0);
    for (const step of steps) assert.match(step, /^if: github\.event_name == 'push' && github\.ref == 'refs\/heads\/main'/);
  });

  it("builds the web app before anything compiles the Mac app, which carries it", () => {
    const steps = workflow.slice(workflow.indexOf("\n  macos:\n"), workflow.indexOf("\n  ci-merge-gate:\n")).split(/^      - /m);
    const compiles = steps.findIndex((step) => step.includes("working-directory: apps/desktop/src-tauri"));
    const needs = ["--prefix apps/web ci", "--prefix apps/worker ci", "--prefix apps/web run build"].map((run) => steps.findIndex((step) => step.includes(run)));
    assert.deepEqual(needs, [...needs].sort((one, other) => one - other));
    for (const at of needs) {
      assert.ok(at > 0 && at < compiles);
      assert.doesNotMatch(steps[at], /^\s*if:/m, "a pull request needs it too");
    }
  });

  it("asks for one Mac at most, because GitHub cancels jobs that wait too long for the next", () => {
    assert.deepEqual(workflow.match(/^[^#\n]*\bmacos-.*$/gm)?.map((line) => line.trim()), ["runs-on: macos-latest"]);
  });
});

describe("an event", () => {
  const paths = () => ["docs/a.md"];
  it("narrows only a pull request", () => {
    assert.equal(classifyEvent("pull_request", paths).full, false);
    for (const event of ["push", "workflow_dispatch", "merge_group", undefined]) assert.equal(classifyEvent(event, paths).full, true);
  });
  it("runs everything when the diff fails", () => {
    const { full, core } = classifyEvent("pull_request", () => {
      throw new Error("no parent");
    });
    assert.deepEqual([full, core], [true, true]);
  });
});

describe("the command", () => {
  const folder = mkdtempSync(join(tmpdir(), "alm-classify-"));
  after(() => rmSync(folder, { recursive: true, force: true }));
  const clean = Object.fromEntries(Object.entries(process.env).filter(([name]) => !/^(GIT_|GITHUB_)/.test(name)));
  const git = (...args) => execFileSync("git", ["-c", "user.name=a", "-c", "user.email=a@example.com", ...args], { cwd: folder, env: clean, stdio: "ignore" });
  const commit = (path) => {
    mkdirSync(dirname(join(folder, path)), { recursive: true });
    writeFileSync(join(folder, path), `${Math.random()}`);
    git("add", "--all");
    git("commit", "--quiet", "--message", "x");
  };
  const run = (event) => {
    const output = join(folder, "..", `${folder.split(/[\\/]/).at(-1)}.out`);
    writeFileSync(output, "");
    const { status, stdout } = spawnSync(process.execPath, [script], { cwd: folder, env: { ...clean, GITHUB_EVENT_NAME: event, GITHUB_OUTPUT: output }, encoding: "utf8" });
    const written = readFileSync(output, "utf8");
    rmSync(output);
    return { status, stdout, written };
  };
  const every = (value) => ["core", "server", "web", "worker", "desktop", "full"].map((scope) => `${scope}=${value}\n`).join("");

  it("writes a line for each scope, and everything when there is no parent to compare with", () => {
    git("init", "--quiet");
    commit("docs/a.md");
    assert.deepEqual(run("pull_request").written, every(true));
    commit("docs/b.md");
    assert.deepEqual(run("pull_request").written, every(false));
    assert.deepEqual(run("push").written, every(true));
  });

  it("warns about a path it doesn't know", () => {
    commit("odd/ü.txt");
    const { status, stdout, written } = run("pull_request");
    assert.equal(status, 0);
    assert.match(stdout, /^::warning::Unmapped path escalated to full CI scope: odd\/ü\.txt$/m);
    assert.equal(written, every(true));
  });
});
