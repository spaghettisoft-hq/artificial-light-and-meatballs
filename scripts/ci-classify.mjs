#!/usr/bin/env node
// Which parts of CI a change needs. Anything it doesn't know runs everything.
//
//   node scripts/ci-classify.mjs     in GitHub Actions, writes one `scope=true|false` line each to GITHUB_OUTPUT
//
// Only a pull request is ever narrowed. Its merge commit is checked out with `fetch-depth: 2`, so the
// first parent is the branch it goes into. A push to main and a manual run check everything.
import { execFileSync } from "node:child_process";
import { appendFileSync, realpathSync } from "node:fs";
import { fileURLToPath } from "node:url";

export const SCOPES = ["core", "server", "web", "worker", "desktop", "site"];

/**
 * The first rule that fits a path decides. A folder is in a scope when that scope's job reads it, so
 * some have more than their own:
 *
 * - The worker runs `apps/web/src/film` as it is, and its tests start the real API.
 * - The web app's tests and types read `apps/worker` and `engines`.
 * - The server has `engines/tools/catalog.json` built in, and the desktop app has the server.
 * - `providers/` is the list of providers. The core has it built in, and with the core the server and the desktop app. The
 *   web app and the worker read it too.
 * - The desktop app has the server and the built web app in it, and the icons in `brand/icons`. Its tests read
 *   the marker in `packaging/`, which the `.deb` gets too.
 * - The web app's tests run the drawing in `brand/mark/build`.
 * - The website has the app's mascot, colors and icons, the mark from `brand/mark/c`, and the list of providers with their
 *   prices. Its tests check the numbers in `README.md`, and the worker's rule for second takes.
 *
 * - The server's own integration tests in `apps/api/tests/it` are one test target of `alm-api`. Only `server` builds and runs
 *   it. The worker, the browser tests and the desktop app take the library or the binary, which never has them.
 *
 * The desktop app also carries what `apps/web/src`, `apps/worker` and `engines` turn into. A pull request that only changes
 * those doesn't wait for a Mac, because `web` builds the page and the offline page, and `worker` runs the worker's bundle.
 * The package itself is then checked on main.
 */
const RULES = [
  [/^brand\/icons\//, ["desktop"]],
  [/^brand\/mark\/build\//, ["web"]],
  [/^(?:README\.md|brand\/mark\/c\/lockup\.svg)$/, ["site"]],
  [/^(?:docs|brand|\.github\/ISSUE_TEMPLATE)\//, []],
  [/^(?:[^/]+\.md|LICENSE|\.gitignore|\.github\/(?:pull_request_template\.md|CODEOWNERS))$/, []],
  [/^crates\//, ["core", "server", "worker", "desktop"]],
  [/^apps\/api\/tests\/it\//, ["server"]],
  [/^apps\/api\//, ["server", "worker", "desktop"]],
  [/^apps\/web\/src\/(?:art|theme)\//, ["web", "worker", "site"]],
  [/^apps\/web\/src\//, ["web", "worker"]],
  [/^apps\/web\/public\//, ["web", "worker", "desktop", "site"]],
  [/^apps\/web\//, ["web", "worker", "desktop"]],
  [/^engines\/tools\/catalog\.json$/, ["core", "server", "desktop", "worker", "web"]],
  [/^apps\/worker\/src\/shoot\/plan\.ts$/, ["worker", "web", "site"]],
  [/^(?:apps\/worker|engines)\//, ["worker", "web"]],
  [/^agents\//, ["worker"]],
  [/^providers\//, SCOPES],
  [/^apps\/site\//, ["site"]],
  [/^apps\/desktop\//, ["desktop"]],
  [/^packaging\//, ["desktop"]],
  [/^fixtures\/engine\//, ["core", "server", "web"]],
  [/^(?:fixtures|seed)\//, ["server", "web"]],
  [/^(?:(?:Cargo|clippy|rustfmt|deny|rust-toolchain)\.toml|Cargo\.lock|\.cargo\/.*)$/, ["core", "server", "desktop", "worker"]],
  // The checks themselves. Listed only so that they don't count as unknown.
  [/^(?:scripts\/|\.github\/workflows\/|(?:mise\.toml|\.gitattributes|\.gitleaks\.toml)$)/, SCOPES],
];

/** `{ core, server, web, worker, desktop, site, full }`, and the paths that no rule knew. */
export function classifyPaths(paths) {
  const needed = new Set();
  const unmapped = [];
  for (const path of paths) {
    const rule = RULES.find(([pattern]) => pattern.test(path));
    if (!rule) unmapped.push(path);
    for (const scope of rule?.[1] ?? SCOPES) needed.add(scope);
  }
  // A change without a single file is not something this understands.
  if (paths.length === 0) for (const scope of SCOPES) needed.add(scope);
  const scopes = Object.fromEntries(SCOPES.map((scope) => [scope, needed.has(scope)]));
  return { ...scopes, full: SCOPES.every((scope) => needed.has(scope)), unmapped };
}

/** What to run for a GitHub event. `changedPaths` is only asked for a pull request, and may throw. */
export function classifyEvent(event, changedPaths) {
  const all = { ...Object.fromEntries(SCOPES.map((scope) => [scope, true])), full: true, unmapped: [] };
  if (event !== "pull_request") return { ...all, why: `${event || "no event"} runs everything` };
  try {
    const paths = changedPaths();
    return { ...classifyPaths(paths), why: `${paths.length} changed files` };
  } catch {
    return { ...all, why: "the changed files are unknown, so everything runs" };
  }
}

const changedPaths = () =>
  execFileSync("git", ["diff", "--name-only", "-z", "--no-renames", "HEAD^1", "HEAD"], { encoding: "utf8", maxBuffer: 2 ** 28 }).split("\0").filter(Boolean);

/** A path is anybody's text. GitHub reads commands from lines, so it may not start one of its own. */
const escape = (text) => text.replace(/%/g, "%25").replace(/\r/g, "%0D").replace(/\n/g, "%0A");

if (process.argv[1] && realpathSync.native(process.argv[1]) === realpathSync.native(fileURLToPath(import.meta.url))) {
  const { unmapped, why, ...scopes } = classifyEvent(process.env.GITHUB_EVENT_NAME, changedPaths);
  for (const path of unmapped) console.log(`::warning::Unmapped path escalated to full CI scope: ${escape(path)}`);
  const lines = Object.entries(scopes).map(([scope, isNeeded]) => `${scope}=${isNeeded}`);
  console.log([`Scope: ${why}.`, ...lines].join("\n"));
  if (process.env.GITHUB_OUTPUT) appendFileSync(process.env.GITHUB_OUTPUT, `${lines.join("\n")}\n`);
}
