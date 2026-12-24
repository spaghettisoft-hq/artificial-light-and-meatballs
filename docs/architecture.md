# Architecture

`docs/protocol.md` is the exact contract. This is the map of what is here today, on the way to M1. [The build plan](build-plan.md) has where it goes: one desktop app with the server, its database and the worker inside.

```mermaid
flowchart LR
  Desktop["Desktop<br/>Tauri window"] --> Web
  Web["Web app<br/>React, IndexedDB outbox"] <-->|"HTTP and server-sent events"| API
  API["API<br/>Rust, Axum"] --> DB[("SQLite<br/>studio.db")]
  API --> Media[("Media folder<br/>named by SHA-256")]
  Worker["Worker<br/>Node 24"] <-->|"claims jobs"| API
  Worker --> Tools["FFmpeg, Chromium,<br/>voice models, agent CLIs"]
  Worker --> Providers["Paid providers"]
  Agents["Agents"] -->|"/mcp"| API
```

| Part | Where | What it is |
| --- | --- | --- |
| API | `apps/api` | Rust, Axum and SQLx, with SQLite built in. Rules, storage, media, MCP at `/mcp` |
| Web | `apps/web` | React and TypeScript. Works offline from its own copy and syncs behind |
| Worker | `apps/worker` | Node 24. Claims jobs from the API, calls models and providers, renders |
| Desktop | `apps/desktop` | A Tauri shell with one window on the web app. macOS only until M2 |
| Domain | `crates/core`, `crates/protocol` | Types, rules and state machines with no IO, and the wire types |
| Engines | `engines` | Media, voices and cuts, as plain functions over files |
| Prompts | `agents` | What the writers, the crew and the panel are told |

## What holds it together

- **One store.** Everything the director can edit is an entity in one table. A change is atomic, has a history and can be undone, whoever made it.
- **One database file.** `ALM_DATA_DIR` has `studio.db`, in WAL mode. One connection writes, so changes commit one after the other, and a commit is on the disk before anybody hears of it. Four others only read, and wait for nobody. `apps/api/src/db.rs` has that and how ids, times and JSON are stored.
- **It comes back.** One server at a time holds `studio.lock`. At each start, and every 15 minutes while something changes, it copies the database with `VACUUM INTO`, reads the copy through, writes its manifest and only then gives the copy its name, which is what makes a backup count. A database in `backups/` whose manifest is gone or can't be read is never deleted. Before it opens the database it looks it over: SQLite's own check, history without gaps, and every entity as its last change left it. A damaged one moves to `quarantine/` and is never touched again. A backup counts only after all of it was read again, whatever its manifest says. The newest whole one is completed with what can still be read, up to the first change that isn't there with everything it wrote, gets money frozen in it, and takes its place in one step. A full disk or a missing right never leads there. When there is no database but anything at all in `backups/`, ALM never starts an empty studio. `apps/api/src/backup.rs` and `recovery.rs` have it, and [the protocol](protocol.md#coming-back-from-a-backup) what clients see.
- **One clock.** Every deadline goes by the `Clock` in the API, which a test can set.
- **One film.** `apps/web/src/film` turns a project into a timeline. The player and the render worker run the same code, so what plays is what gets rendered.
- **Jobs are leased.** A worker that dies loses its lease, and the job runs again. Paid jobs are the exception: when nobody knows whether one went through, it stays `unknown` until the director decides.
- **Money has one door.** Only the API records an approval, and no agent can make one.
- **It stays on this machine.** The API binds to loopback or a Unix socket, and answers only when `Host` names this machine.
