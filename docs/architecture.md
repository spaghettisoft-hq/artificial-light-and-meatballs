# Architecture

`docs/protocol.md` is the exact contract. This is the map of what is here today. [The build plan](build-plan.md) has where it goes: one desktop app with the worker inside too.

```mermaid
flowchart LR
  Desktop["Desktop app<br/>Tauri window"] --> Web
  Desktop -->|"starts and stops, in its own process"| API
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
| API | `apps/api` | Rust, Axum and SQLx, with SQLite built in. Rules, storage, media, MCP at `/mcp`. A library for the desktop app, and the program `alm-api` for development |
| Web | `apps/web` | React and TypeScript. Works offline from its own copy and syncs behind |
| Worker | `apps/worker` | Node 24. Claims jobs from the API, calls models and providers, renders |
| Desktop | `apps/desktop` | A Tauri app with the API inside and one window on the web app. macOS only until M2 |
| Domain | `crates/core`, `crates/protocol` | Types, rules and state machines with no IO, and the wire types |
| Engines | `engines` | Media, voices, cuts, shots in rough 3D and effects, as plain functions over files |
| Prompts | `agents` | What the writers, the crew and the panel are told |
| Website | `apps/site` | One static page for GitHub Pages, and no part of the app. It reads the mascot and the colors from `apps/web`, and the providers and prices from `providers/registry.json` |

## What holds it together

- **One store.** Everything the director can edit is an entity in one table. A change is atomic, has a history and can be undone, whoever made it.
- **One database file.** `ALM_DATA_DIR` has `studio.db`, in WAL mode. One connection writes, so changes commit one after the other, and a commit is on the disk before anybody hears of it. Four others only read, and wait for nobody. `apps/api/src/db.rs` has that and how ids, times and JSON are stored.
- **It comes back.** One server at a time holds `studio.lock`, and so does each request, so another server gets it only once the last request is over. Until a server has it, it leaves the database, `session.json` and the Unix socket alone. SQLite never writes the `-wal` file into the database by itself at the end: only a clean end does that, and never with a damaged one. At each start, every 15 minutes while something changes, and a minute after the last one when a monthly cap or a metered call did, it copies the database with `VACUUM INTO`, reads the copy through, writes its manifest and only then gives the copy its name, which is what makes a backup count. A database in `backups/` whose manifest is gone or can't be read is never deleted. Before it opens the database it looks it over: SQLite's own check, history without gaps, and every entity as its last change left it. A damaged one moves to `quarantine/` and is never touched again. A backup counts only after all of it was read again, whatever its manifest says. The newest whole one is completed with what can still be read, up to the first change that isn't there with everything it wrote, gets money frozen in it, and takes its place in one step. A full disk or a missing right never leads there. When there is no database but anything at all in `backups/`, ALM never starts an empty studio. `apps/api/src/backup.rs` and `recovery.rs` have it, and [the protocol](protocol.md#coming-back-from-a-backup) what clients see.
- **One clock.** Every deadline goes by the `Clock` in the API, which a test can set.
- **One film.** `apps/web/src/film` turns a project into a timeline. The player and the render worker run the same code, so what plays is what gets rendered.
- **Models for sound run in programs of their own.** `engines/audio/program.ts` starts one with the director's pack, asks it in lines of JSON, and ends it with everything it started when it hangs or its job is cancelled. `engines/audio/adapters` has a file for each kind of model, and nothing lists them. `engines/audio/manifest.ts` and `beat-sync.ts` are plain sums, and the web app has them inside too.
- **One set of effects.** `engines/postfx/steps.ts` says what each effect does to a frame, step by step. The graphics card, the processor and the preview in the page all take the same steps. The web app has it inside.
- **Jobs are leased.** A worker that dies loses its lease, and the job runs again. Paid jobs are the exception: when nobody knows whether one went through, it stays `unknown` until the director decides.
- **Money has one door.** Only the API records an approval or a monthly cap, and no agent can make one. It goes by its own copy of `providers/registry.json` for who costs money and who is outside.
- **What is private stays.** `crates/core/src/policy.rs` decides whether a job leaves this machine, by who would do the work, and refuses it for anything in the `private` workspace. The worker checks again at the one place where a question goes out.
- **Keys have one way in and none out.** `apps/api/src/secrets.rs` keeps API keys in the system's keychain or a private file, never in both, and refuses when it can't get at the one that has them. The worker gets one only from the app that started it, over a pipe.
- **It stays on this machine.** The API binds to loopback or a Unix socket, and answers only when `Host` names this machine.
- **It knows who asks.** Each start makes one secret for the director and one for agents, and an agent's never counts as the director's. `apps/api/src/session.rs` has both.
