import assert from "node:assert/strict";
import { spawnSync } from "node:child_process";
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { test } from "node:test";
import { fileURLToPath } from "node:url";
import { isNewer, nightlyVersion } from "./set-version.mjs";

const repo = fileURLToPath(new URL("..", import.meta.url));
const FILES = [
  "Cargo.toml",
  "apps/desktop/src-tauri/tauri.conf.json",
  "apps/desktop/src-tauri/Cargo.toml",
  "apps/desktop/src-tauri/Cargo.lock",
  ...["apps/desktop", "apps/web", "apps/worker", "engines"].flatMap((folder) => [`${folder}/package.json`, `${folder}/package-lock.json`]),
];

/** The script in a folder of its own, with a copy of the real files, and what it says there. */
function copy(t) {
  const root = mkdtempSync(join(tmpdir(), "alm-version-"));
  t.after(() => rmSync(root, { recursive: true, force: true }));
  for (const file of [...FILES, "scripts/set-version.mjs"]) {
    mkdirSync(dirname(join(root, file)), { recursive: true });
    cpSync(join(repo, file), join(root, file));
  }
  const read = (file) => readFileSync(join(root, file), "utf8");
  return {
    read,
    all: () => Object.fromEntries(FILES.map((file) => [file, read(file)])),
    write: (file, change) => writeFileSync(join(root, file), change(read(file))),
    run: (...args) => {
      const { status, stdout, stderr } = spawnSync(process.execPath, [join(root, "scripts/set-version.mjs"), ...args], { encoding: "utf8" });
      return { status, said: stdout + stderr };
    },
  };
}

test("every part gets the version, and nothing else changes", (t) => {
  const { all, read, run } = copy(t);
  const before = all();
  for (const version of ["12.0.3-beta.10", "0.1.1-nightly.20261225.42", "0.4.0"]) {
    assert.equal(run(version).status, 0);
    assert.deepEqual(run("--check", version), { status: 0, said: `Everything is version ${version}.\n` });
    assert.equal(JSON.parse(read("apps/desktop/src-tauri/tauri.conf.json")).version, version);
    for (const folder of ["apps/desktop", "apps/web", "apps/worker", "engines"]) {
      const lock = JSON.parse(read(`${folder}/package-lock.json`));
      assert.deepEqual([JSON.parse(read(`${folder}/package.json`)).version, lock.version, lock.packages[""].version], [version, version, version]);
    }
  }
  const lines = (text) => text.split("\n");
  for (const [file, text] of Object.entries(all())) {
    const changed = lines(text).filter((line, index) => line !== lines(before[file])[index]);
    const expected = file === "Cargo.toml" ? 0 : file.endsWith("package-lock.json") ? 2 : 1;
    assert.equal(changed.length, expected, file);
    assert(changed.every((line) => /^ *"?version"?(?: =|:) "0\.4\.0",?$/.test(line)), file);
  }
});

test("a check names every file that disagrees, and changes nothing", (t) => {
  const { all, run, write } = copy(t);
  run("0.4.0");
  for (const file of ["apps/worker/package.json", "apps/desktop/src-tauri/Cargo.lock"]) write(file, (text) => text.replace('"0.4.0"', '"0.3.0"'));
  const before = all();
  const { status, said } = run("--check", "0.4.0");
  assert.equal(status, 1);
  assert.match(said, /apps\/worker\/package\.json has 0\.3\.0/);
  assert.match(said, /src-tauri\/Cargo\.lock has 0\.3\.0/);
  assert.equal(said.trim().split("\n").length, 3);
  assert.deepEqual(all(), before);
});

test("a workspace with a version of its own gets it too", (t) => {
  const { read, run, write } = copy(t);
  write("Cargo.toml", (text) => text.replace("[workspace.package]\n", '[workspace.package]\nversion = "0.0.0"\n'));
  assert.equal(run("--check", "0.4.0").status, 1);
  assert.equal(run("0.4.0").status, 0);
  assert.match(read("Cargo.toml"), /\[workspace\.package\]\nversion = "0\.4\.0"\n/);
});

test("only a plain version is one, and a file without a place for it stops everything", (t) => {
  const { all, run, write } = copy(t);
  const before = all();
  for (const bad of ["v0.4.0", "0.4", "0.4.0.1", "01.4.0", "0.4.0-beta", "0.4.0-beta.01", "0.4.0-rc.1", "0.4.0+1", "0.4.0-nightly", "0.4.0-nightly.20261225", "0.4.0-nightly.20261225.042", "0.4.0-nightly.20261225.4.2", "0.4.0-nightly.2026122.4", "0.4.0-nightly.20261325.4", "0.4.0-nightly.20261200.4", "0.4.0-nightly.02026122.4", "0.4.0-nightly.20261225.a", "0.4.0-nightly.20261225.-4", "0.4.0-beta.1.20261225", "0.4.0-Nightly.20261225.4", "v0.4.0-nightly.20261225.4", '0.4.0"', "0.4.0\n", ""]) {
    assert.equal(run(bad).status, 1, bad);
    assert.equal(run("--check", bad).status, 1, bad);
  }
  assert.equal(run().status, 1);
  assert.equal(run("0.4.0", "0.5.0").status, 1);
  assert.deepEqual(all(), before);

  write("engines/package.json", (text) => text.replace(/^ {2}"version".*\n/m, ""));
  const without = all();
  assert.match(run("0.4.0").said, /engines\/package\.json has no version/);
  assert.deepEqual(all(), without);
});

test("a nightly build comes after what is out and before the next release", (t) => {
  const { all, run } = copy(t);
  for (const [current, nightly] of [
    ["0.0.0", "0.0.1-nightly.20261225.42"],
    ["0.1.0", "0.1.1-nightly.20261225.42"],
    ["0.2.0-beta.1", "0.2.1-nightly.20261225.42"],
    ["1.9.9", "1.9.10-nightly.20261225.42"],
    ["0.1.1-nightly.20261224.41", "0.1.2-nightly.20261225.42"],
  ]) {
    assert.equal(run(current).status, 0);
    const before = all();
    assert.deepEqual(run("--nightly", "20261225", "42"), { status: 0, said: `${nightly}\n` });
    assert.deepEqual(all(), before, "It only says it.");
    assert(isNewer(nightly, current));
    assert(isNewer(nightly.split("-")[0], nightly));
  }
  for (const bad of [[], ["20261225"], ["20261225", ""], ["20261225", "042"], ["20261225", "4.2"], ["20261225", "x"], ["2026-12-25", "42"], ["20261232", "42"], ["", "42"], ["20261225", "42", "1"]]) {
    const { status, said } = run("--nightly", ...bad);
    assert.equal(status, 1, bad.join(" "));
    assert.doesNotMatch(said, /^0\./);
  }
  assert.throws(() => nightlyVersion("0.1", "20261225", "42"), /not a version/);
});

test("versions are in the order that installed copies go by", () => {
  const order = ["0.0.9", "0.1.0-beta.2", "0.1.0-beta.10", "0.1.0", "0.1.1-beta.1", "0.1.1-nightly.20261224.99", "0.1.1-nightly.20261225.4", "0.1.1-nightly.20261225.42", "0.1.1", "0.1.10", "0.2.0-beta.1", "0.2.0", "0.10.0", "1.0.0"];
  for (const [at, one] of order.entries()) for (const [other, two] of order.entries()) assert.equal(isNewer(one, two), at > other, `${one}, ${two}`);
  assert.throws(() => isNewer("0.1.0", "latest"), /not a version/);
});
