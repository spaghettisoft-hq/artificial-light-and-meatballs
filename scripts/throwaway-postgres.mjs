#!/usr/bin/env node
// A private Postgres 18 in a temporary folder, reached only through a Unix socket there.
//
// As a command, it runs another command with DATABASE_URL set, then removes everything:
//   node scripts/throwaway-postgres.mjs cargo test
import { execFileSync, spawn } from "node:child_process";
import { existsSync, mkdtempSync, readdirSync, rmSync } from "node:fs";
import { constants, tmpdir } from "node:os";
import { delimiter, join } from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { pathToFileURL } from "node:url";

// Every `sqlx::test` may hold 5 connections, and all of them together share 20. With more than four at once
// they wait for each other, and on a busy Mac one gives up with `PoolTimedOut`.
const TESTS_AT_ONCE = "4";

/** The folder with `postgres` and `initdb`. Only version 18 will do. */
export function findPostgres() {
  if (process.env.ALM_POSTGRES_BIN) return process.env.ALM_POSTGRES_BIN;
  const store = existsSync("/nix/store") ? readdirSync("/nix/store") : [];
  const folders = [
    "/run/current-system/sw/bin",
    ...store.filter((name) => /-postgresql-18[\d.]*$/.test(name)).map((name) => `/nix/store/${name}/bin`),
    "/opt/homebrew/opt/postgresql@18/bin",
    "/usr/local/opt/postgresql@18/bin",
    "/usr/lib/postgresql/18/bin",
    "/usr/pgsql-18/bin",
    ...(process.env.PATH ?? "").split(delimiter).filter(Boolean),
  ].filter((folder) => existsSync(join(folder, "initdb")));
  const found = folders.find((folder) =>
    / 18\./.test(execFileSync(join(folder, "postgres"), ["-V"], { encoding: "utf8" })),
  );
  if (!found) throw new Error("No Postgres 18 here. Set ALM_POSTGRES_BIN to the folder that has it.");
  return found;
}

/**
 * Starts Postgres. The function it adds to `cleanups` kills it and removes its folder, and is
 * there before Postgres is, so a signal while it starts leaves nothing behind.
 */
export async function startPostgres(cleanups) {
  const bin = findPostgres();
  // A Unix socket path has to stay under 104 bytes, and some temporary folders are deep.
  const base = tmpdir().length < 70 ? tmpdir() : "/tmp";
  const folder = mkdtempSync(join(base, "alm-pg-"));
  const data = join(folder, "data");
  const url = `postgres://alm@localhost/postgres?host=${folder}`;
  let child;
  cleanups.push(async () => {
    if (child && child.exitCode === null && child.signalCode === null) {
      const gone = new Promise((resolve) => child.once("exit", resolve));
      child.kill("SIGQUIT");
      await gone;
    }
    rmSync(folder, { recursive: true, force: true });
  });
  execFileSync(join(bin, "initdb"), ["-D", data, "-U", "alm", "-A", "trust", "-E", "UTF8", "--no-locale", "--no-sync"], {
    stdio: ["ignore", "ignore", "inherit"],
  });
  const settings = ["listen_addresses=", "fsync=off", "full_page_writes=off", "max_connections=200", "log_min_messages=fatal"];
  // Its own process group, so Ctrl-C in a terminal reaches us and not Postgres.
  child = spawn(join(bin, "postgres"), ["-D", data, "-k", folder, ...settings.flatMap((s) => ["-c", s])], {
    stdio: ["ignore", "ignore", "inherit"],
    detached: true,
  });
  for (const deadline = Date.now() + 15_000; !isReady(bin, folder); await sleep(25)) {
    if (child.exitCode !== null || Date.now() > deadline) throw new Error("Postgres did not start.");
  }
  return { url, pid: child.pid };
}

function isReady(bin, folder) {
  try {
    execFileSync(join(bin, "pg_isready"), ["-q", "-h", folder, "-U", "alm"]);
    return true;
  } catch {
    return false;
  }
}

if (import.meta.url === pathToFileURL(process.argv[1] ?? "").href) {
  const [command, ...args] = process.argv.slice(2);
  if (!command) throw new Error("usage: throwaway-postgres.mjs <command> [args]");
  const cleanups = [];
  let child;
  let asked = false;
  for (const signal of ["SIGINT", "SIGTERM"]) {
    process.on(signal, () => {
      asked = true;
      child?.kill(signal);
    });
  }
  try {
    const { url } = await startPostgres(cleanups);
    if (!asked) {
      child = spawn(command, args, { stdio: "inherit", env: { RUST_TEST_THREADS: TESTS_AT_ONCE, ...process.env, DATABASE_URL: url } });
      process.exitCode = await new Promise((resolve, reject) => {
        child.once("error", reject);
        child.once("exit", (code, signal) => resolve(code ?? 128 + constants.signals[signal]));
      });
    }
  } finally {
    for (const cleanup of cleanups) await cleanup();
  }
}
