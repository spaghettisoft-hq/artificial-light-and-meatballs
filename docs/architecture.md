# Architecture

`docs/protocol.md` is the exact contract. This is the map of what is here today, at M0. [The build plan](build-plan.md) has where it goes: one desktop app with the server, a SQLite database and the worker inside.

```mermaid
flowchart LR
  Desktop["Desktop<br/>Tauri window"] --> Web
  Web["Web app<br/>React, IndexedDB outbox"] <-->|"HTTP and server-sent events"| API
  API["API<br/>Rust, Axum"] --> DB[("Postgres 18")]
  API --> Media[("Media folder<br/>named by SHA-256")]
  Worker["Worker<br/>Node 24"] <-->|"claims jobs"| API
  Worker --> Tools["FFmpeg, Chromium,<br/>voice models, agent CLIs"]
  Worker --> Providers["Paid providers"]
  Agents["Agents"] -->|"/mcp"| API
```

| Part | Where | What it is |
| --- | --- | --- |
| API | `apps/api` | Rust, Axum and SQLx over Postgres 18. Rules, storage, media, MCP at `/mcp` |
| Web | `apps/web` | React and TypeScript. Works offline from its own copy and syncs behind |
| Worker | `apps/worker` | Node 24. Claims jobs from the API, calls models and providers, renders |
| Desktop | `apps/desktop` | A Tauri shell with one window on the web app. macOS only until M2 |
| Domain | `crates/core`, `crates/protocol` | Types, rules and state machines with no IO, and the wire types |
| Engines | `engines` | Media, voices and cuts, as plain functions over files |
| Prompts | `agents` | What the writers, the crew and the panel are told |

## What holds it together

- **One store.** Everything the director can edit is an entity in one table. A change is atomic, has a history and can be undone, whoever made it.
- **One film.** `apps/web/src/film` turns a project into a timeline. The player and the render worker run the same code, so what plays is what gets rendered.
- **Jobs are leased.** A worker that dies loses its lease, and the job runs again. Paid jobs are the exception: when nobody knows whether one went through, it stays `unknown` until the director decides.
- **Money has one door.** Only the API records an approval, and no agent can make one.
- **It stays on this machine.** The API binds to loopback or a Unix socket, and answers only when `Host` names this machine.
