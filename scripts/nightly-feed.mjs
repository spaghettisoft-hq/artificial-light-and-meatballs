#!/usr/bin/env node
// Puts a release that is out into the feed of whoever chose Nightly, unless something newer is there.
//
//   node scripts/nightly-feed.mjs <latest.json> <commit> <remote>
//
// The branch `feeds` has only two files and a history of its own: `nightly.json`, which is the `latest.json` of the
// newest release of any kind, and `nightly-commit.txt`, the commit that it was built from. Installed copies read the first
// one from raw.githubusercontent.com. The release workflow reads the second one, and builds nothing twice.
import { execFileSync } from "node:child_process";
import { copyFileSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { fileURLToPath } from "node:url";
import { isNewer } from "./set-version.mjs";

const BRANCH = "refs/heads/feeds";
const FEED = "nightly.json";
const COMMIT = "nightly-commit.txt";
/** Another release may get there between reading the branch and pushing to it. */
const TRIES = 5;

const versionOf = (file) => JSON.parse(readFileSync(file, "utf8")).version;

/** Says what it did in one line. `meanwhile` is for a test. */
export function publishFeed({ feed, commit, remote, meanwhile = () => {} }) {
  if (!/^[0-9a-f]{40}$/.test(commit)) throw new Error(`${JSON.stringify(commit)} is no commit.`);
  const version = versionOf(feed);
  // It also throws when that is no version.
  isNewer(version, version);
  for (let left = TRIES; left > 0; left -= 1) {
    const folder = mkdtempSync(join(tmpdir(), "alm-feeds-"));
    const git = (...args) => execFileSync("git", args, { cwd: folder, encoding: "utf8", stdio: ["ignore", "pipe", "inherit"] });
    try {
      git("init", "--quiet");
      // It fails when nobody answers, so that is never taken for a branch that isn't there yet.
      if (git("ls-remote", remote, BRANCH) === "") {
        git("checkout", "--quiet", "--orphan", "feeds");
      } else {
        git("fetch", "--quiet", "--depth=1", remote, BRANCH);
        git("checkout", "--quiet", "-B", "feeds", "FETCH_HEAD");
        const there = versionOf(join(folder, FEED));
        if (!isNewer(version, there)) return `The nightly feed keeps ${there}, because ${version} is not newer.`;
      }
      copyFileSync(feed, join(folder, FEED));
      writeFileSync(join(folder, COMMIT), `${commit}\n`);
      git("add", FEED, COMMIT);
      git(
        "-c", "user.name=github-actions[bot]",
        "-c", "user.email=41898282+github-actions[bot]@users.noreply.github.com",
        "commit", "--quiet", "--message", `ALM ${version}`,
      );
      meanwhile();
      try {
        // Never by force. When somebody was faster it is refused, and the next try starts from theirs.
        git("push", "--quiet", remote, `HEAD:${BRANCH}`);
        return `The nightly feed has ${version} now.`;
      } catch (error) {
        if (left === 1) throw error;
      }
    } finally {
      rmSync(folder, { recursive: true, force: true });
    }
  }
}

if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  const [feed, commit, remote, ...rest] = process.argv.slice(2);
  try {
    if (!remote || rest.length > 0) throw new Error("Usage: node scripts/nightly-feed.mjs <latest.json> <commit> <remote>");
    console.log(publishFeed({ feed, commit, remote }));
  } catch (error) {
    console.error(error.message);
    process.exitCode = 1;
  }
}
