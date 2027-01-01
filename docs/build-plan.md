# Artificial Light and Meatballs — Architecture & Build Plan

> **This is where ALM is going, and most of it isn't built yet.** [Architecture](architecture.md) describes what is in the repository today, and the [milestones](#5-phased-build-milestones-m0--m5) say what lands when. [What comes after M4](#6-post-m4-structural-overhaul-track-a--track-b) changes the rooms.

**Organization:** `spaghettisoft-hq` (Spaghettisoft, LLC)  
**Repository:** `spaghettisoft-hq/artificial-light-and-meatballs`  
**Binary / Bundle ID / URL Scheme / Data Dir:** `alm` · `com.spaghettisoft.alm` · `alm://` · `spaghettisoft/alm/` *(no spaces in our own names)*  
**License:** MIT (with on-demand FFmpeg & model downloads into `spaghettisoft/alm/tools/` on first run)  
**Independence:** Artificial Light and Meatballs is an independent open-source project and is not affiliated with OpenAI, Anthropic, Google, xAI, Higgsfield, fal.ai, Kie AI, or ElevenLabs. Users are responsible for complying with their providers' terms.  
**Target Platforms:** Windows 10/11 (`x64`), macOS 14+ on Apple silicon (`arm64`), Linux (`x64` — AppImage, `.deb`, AUR `alm-bin` for Arch/Omarchy)

---

## 1. Tech Stack & Standalone Architecture

At M0 the studio is **three separate parts**: a Rust API with Postgres, a Node worker with FFmpeg and the agent CLIs, and a thin macOS window around the web app.

The plan is to collapse all three into **one self-contained desktop app** for Windows, macOS, and Linux—no server, no Postgres install, and no terminal required—and rebuild the UI layer around **Vercel Labs UI SDK (`@ui-sdk/core`) + `json-render`** so the agent has real-time awareness and control over every screen, paving the way for a voice-first directing experience.

```mermaid
flowchart TB
  subgraph Desktop["Artificial Light and Meatballs (Tauri 2 Desktop App)"]
    UI["React 19 + TypeScript + Vite Studio UI<br/>UI SDK (@ui-sdk/core + /agent snapshot/act)<br/>json-render (@json-render/core + /react GenUI)<br/>IndexedDB crash-safe outbox + live film player"]
    Shell["Tauri 2 Rust Host<br/>Native window · OS Keychain (+ Linux file fallback)<br/>Auto-updater · First-run tools/ downloader · Process supervisor"]
    API["Embedded Studio API (Rust / Axum)<br/>127.0.0.1, on a port it keeps + two secrets per launch<br/>Entity store · Revisions/Undo · Spending ledger · /mcp"]
    DB[("Embedded SQLite (WAL mode)<br/>+ verified rolling backups")]
    Media[("Local Media Store<br/>Content-addressed SHA-256 blobs")]
    Worker["Managed Worker Sidecar (Bundled TS + Node 24)<br/>Runs jobs · Shares src/film with Web UI<br/>Drives UI SDK agent bridge & streams json-render specs"]
  end

  subgraph Tools["Space-Free spaghettisoft/alm/tools/ (Downloaded On-Demand, SHA-256 Verified)"]
    FFmpeg["FFmpeg + FFprobe<br/>Video/audio assembly"]
    Voice["Local voice models from the catalog<br/>Defaults or the user's choice (TTS + STT)"]
    Browser["System Edge / Chrome / Chromium<br/>(via playwright-core)<br/>Titles, captions, slides"]
    CLIs["Official Subscription CLIs<br/>codex · claude · gemini · higgsfield"]
  end

  subgraph Cloud["External Providers (User's Own Accounts)"]
    Subs["Subscription Plans (First-Class)<br/>ChatGPT · Claude · Gemini"]
    APIs["Direct API Keys<br/>OpenRouter · OpenAI · Anthropic · Gemini · xAI (Grok) · Ollama"]
    Prod["Production Media<br/>Higgsfield · fal.ai · Kie AI · ElevenLabs"]
  end

  UI <-->|"HTTP + SSE + UI SDK bridge (loopback)"| API
  Shell -->|"embeds"| API
  Shell -->|"supervises"| Worker
  Shell -->|"downloads & verifies"| Tools
  API --> DB
  API --> Media
  Worker <-->|"claims jobs + scoped /mcp"| API
  Worker --> FFmpeg
  Worker --> Voice
  Worker --> Browser
  Worker --> CLIs
  CLIs --> Subs
  Worker --> APIs
  Worker --> Prod
```

### Space-Free On-Disk Layout

Everything we name is space-free and grouped under `spaghettisoft/alm/`, which prevents most quoting bugs in Windows PowerShell, FFmpeg concat, and Linux shells. The folder above it belongs to the system or the user and can still have a space, as macOS's standard `~/Library/Application Support/` does. So M2 also passes every path as its own argument, quotes it in FFmpeg's concat lists, and tests with a space in it:

- **Windows:** `%LOCALAPPDATA%\spaghettisoft\alm\` (`tools\`, `data\studio.db`, `data\backups\`, `media\`, `cache\`)
- **macOS:** `~/Library/Application Support/spaghettisoft/alm/` (`tools/`, `data/studio.db`, `data/backups/`, `media/`, `cache/`)
- **Linux (XDG):** `~/.local/share/spaghettisoft/alm/` (`tools/`, `data/studio.db`, `data/backups/`, `media/`), `~/.config/spaghettisoft/alm/`, `~/.cache/spaghettisoft/alm/`

### Why Each Layer Earns Its Place

| Layer | Technology | Role & Cross-Platform Notes |
| :--- | :--- | :--- |
| **Desktop Host** | **Tauri 2 (Rust)** | Small installer (~40 MB), native OS WebView, signed auto-updater, OS Keychain (`keyring` crate with encrypted `0600` fallback on minimalist Linux setups like Omarchy/Hyprland when no Secret Service daemon runs), and clean process supervision. |
| **Core Domain** | **Rust (`crates/core`)** | Pure, IO-free business rules, state machines, merge semantics, spending caps, and rights checks. |
| **Local Studio API** | **Rust + Axum + SQLite (`sqlx`)** | Embedded inside the Tauri binary on `127.0.0.1`, on a port it picks once and keeps, with new secrets for each launch. Owns the event-sourced entity store, full revision/undo history, spending safety ledger, content-addressed media store, SSE push, and local `/mcp`. Backs the database up while it runs, and checks it at every start ([below](#protecting-the-directors-work-m1)). |
| **Studio UI & Agent Surface** | **React 19 + TS + Vite + Vercel Labs UI SDK (`@ui-sdk/core`) + `json-render`** | Served locally from the embedded API (<1 ms load—so the old 90 KB web-budget objection to UI SDK no longer applies). **UI SDK (`@ui-sdk/core/agent`)** exposes live `snapshot` and `act` across every control so the voice/crew agent can see and operate the entire studio without DOM scraping. **`json-render` (`@json-render/core` + `/react`)** lets the agent stream safe, catalog-constrained GenUI views (`SpecStream` JSON patches) using our tested studio components. |
| **Worker & Engines** | **Bundled TS (`esbuild`) on bundled Node 24 sidecar** | Runs all creative, AI, voice, and render jobs off the UI thread. Imports the exact same `src/film` timeline math and card templates as the UI, so **preview is mathematically frame-identical to the rendered MP4**. |
| **Local Media & Voice** | **FFmpeg, Edge/Chrome/Chromium, and local voice models from a [catalog](#local-tools--model-catalog-m2)** | Keeps rough cuts, dictation, and final assembly **100% local and free**. No voice model is built in: Kokoro and Parakeet are what M0 uses, and the first candidates for the recommended defaults. |

### Linux Support Notes (Omarchy / Arch / Wayland / X11)
- **WebKitGTK codecs:** Video playback on Linux uses GStreamer (`gst-libav`, `gst-plugins-good`, `gst-plugins-bad`). App checks codec availability on startup and prints an exact 1-line package hint (`pacman -S ...` / `apt install ...`) if missing.
- **Wayland / Hyprland (Omarchy):** Use standard Tauri window controls and `data-tauri-drag-region` instead of macOS `objc2` overlay hacks.
- **Headless browser for cards/slides:** Auto-detect system Chromium/Chrome/Brave/Edge on Linux; fall back to downloading Playwright's lightweight Chromium headless shell into `alm/tools/` only if none is installed.
- **Packaging:** GitHub Actions produces **AppImage**, **`.deb`**, and an **AUR `alm-bin` `PKGBUILD`** for Arch/Omarchy users.

### Protecting the Director's Work (M1)

One SQLite file will hold every project, so losing or corrupting it is as serious as a double charge:

- **Rolling online backups.** The app copies the live database by itself with `VACUUM INTO` or SQLite's backup API, never by copying the file under a running WAL. A backup counts, and an older one may go, only after it passes its own integrity check.
- **A check at every start,** before anything writes. A damaged database is set aside and never overwritten or deleted. The app then comes back from the newest backup that is whole, says what time it is from, and allows no spending until the director has seen that.
- **Recovery can't spend.** A backup may be older than the last paid job. After a restore, a paid job whose outcome the backup can't know counts as `unknown` and is never submitted again.
- **The browser's outbox survives it.** Edits that the restored database hasn't seen are merged in again, and none are dropped in silence.

### Local Tools & Model Catalog (M2)

What the app can download is **data and not code**. Each entry in the catalog names a tool or model, what it does (`tts`, `stt`, `media`, …), its files with their SHA-256, size, license, platforms, and the adapter that runs it.

- **Accept Recommended Defaults** is one click, and the fast path for nearly everybody.
- **Choose Models** opens a picker with the size, the license and a sample to listen to.
- **It is open.** A new model that an existing adapter can run is one more entry. Users can add local TTS and STT models of their own. The app marks those as theirs and pins the checksum of what they added.

M2 also drops `kokoro-js` and `@huggingface/transformers`. They are what brings in prebuilt `libvips` (LGPL, through `sharp`) and `espeak-ng` (GPL, inside `phonemizer`), so without them neither is bundled in the installer. Whatever takes over a voice model's pronunciation has to pass the same license check.

| Tool / Model | Size | When It Downloads | Purpose |
| :--- | :--- | :--- | :--- |
| **FFmpeg + FFprobe** | ~80 MB | In the background during onboarding | Proxies, waveforms, audio mix, frame-exact MP4 assembly |
| **A local voice (TTS)** — candidate default: Kokoro 82M | ~330 MB | With the recommended defaults, or once chosen in the picker | Free, fast, private rough-cut voices |
| **Local dictation (STT)** — Whisper, small or large by the computer | 80–550 MB | Opt-in during onboarding (or on first mic press) | Free, private speech-to-text. Parakeet can still be chosen |
| **Music, sounds and lip-sync** — ACE-Step 1.5, MOSS-SoundEffect 2, MuseTalk 1.5 | 3–11 GB each | Only when chosen by name in Settings | Scores, effects and moving lips, made on this computer |
| **Official CLIs (`codex`, `claude`, `gemini`, `higgsfield`)** | ~20–80 MB each | Only when user connects that provider | First-class subscription sign-in with zero terminal friction |

### ALM Engine & Local Audio v2

The two parts line up with everything above and add no new way to spend or to leave the machine. Slice 0 has the job types, the shapes and the checks. Slice 1 has the ALM Previs Engine: the solver, the page that draws, the worker's `previs` job and 3D Previs in Rough Cut. Slice 2 has stills that follow each other from the frames in 3D, and the worker's `inspect` job with the check before the shoot in Rough Cut. Slice 3 sends the shot in 3D and those stills to the model that films it, puts words another way for the filters of providers, never sends again what one turned down, and measures each take before a model looks at it. Slice 4 has the ALM Post-FX Engine: the effects, a shader of the director's own, the tracker behind Logo Repair, the worker's `postfx` job, and one drawer that "Fix with Code" in Edit and "Fix locally with GPU Post-FX" in Produce both open. Slice 5 has the Pluggable Local Audio Engine v2: a catalog in which each model says its own terms, its computer and its controls, the worker's `audio` job, voices that take direction, a yes for every copied voice, the beat, and cuts that land on it.

| Part | What it is | How it fits |
| :--- | :--- | :--- |
| **ALM Previs Engine** (`previs`) | A shot in rough 3D: Three.js on the GPU, in a sandboxed page without a network, exported as H.264 with WebCodecs | Judge the framing and the move before a paid take. Cards, captions and slides stay on the CPU, so they are the same everywhere |
| **ALM Post-FX Engine** (`postfx`) | A typed graph of effects, and one shader of its own: WGSL on `vgpu/node`, in a process that a watchdog can end. The processor does the same without a graphics card. Logos are followed with code of ALM's own | Effects on takes and cuts without another provider. A stack that was used is never changed, and neither is the take or the cut it was for |
| **Local looks** (`inspect`) | The stills of a scene are measured and held against what they follow, or shown to a vision model in Ollama or LM Studio | Works offline and for a `private` film |
| **Pluggable Local Audio Engine v2** (`audio`, `voice`) | The [catalog](#local-tools--model-catalog-m2) again, for voices, dictation, music, sounds and lip-sync, with the license of the code, the license of the weights and the rights to the sounds each on its own. Each model runs in a program of its own, on a pack that the director brings | ALM's own picks are Apache-2.0, MIT, BSD or ISC, and the largest that fits the computer. The director can add others with one entry |

All four jobs cost nothing and stay here, and the server refuses one that names a provider outside. [The decisions](decisions.md) say why, and [the wire contract](protocol.md#the-alm-engine) has the shapes. A ComfyUI of the director's own is for Phase 2 or later, and is never bundled.

---

## 2. How the Programmatic Ideation & Agent Pipeline Works

The studio does **not** hand an unconstrained coding agent the keys to your computer. Every creative action is a **deterministic, typed job** (`apps/worker/src/jobs/*`) where LLMs act as sandboxed specialists behind strict Zod schemas and an isolated per-run MCP proxy (`Desk`).

A Video / Film project moves through five rooms in production order, **Script → Rough Cut → Produce → Edit → Publish**, and its story is **Scene → Beat → Shot**. The jobs below keep their names, and each one belongs to a room. [Track A](#6-post-m4-structural-overhaul-track-a--track-b) is what builds these rooms:

```mermaid
flowchart LR
  subgraph Script["Script"]
    Idea["1a. Idea<br/>(Typed or spoken, transcribed locally)"]
    Import["1b. Existing script<br/>(Uploaded or pasted, kept verbatim)"]
    Pitch["2. Writers' Room (pitch job)<br/>1–3 models write blind in parallel<br/>Streamed live via partial JSON"]
    Merge["3. Editor (write job)<br/>Synthesizes 1 script from all takes<br/>Preserves user's exact lines<br/>Saves alternate ways per scene"]
    Story["Scenes, beats & shots"]
  end
  subgraph Rough["Rough Cut"]
    Draw["4. Storyboard (draw job)<br/>Draws empty sets first for consistency<br/>Then frames w/ cast & product refs"]
    Tune["5. Card-by-card tuning & Crew (crew job)<br/>Fast warm session for voice/markup notes<br/>Scoped MCP Desk for structured edits"]
    Free["6. Free rough cut<br/>Local voices + live timeline<br/>Judge the joke before spending $0.01"]
  end
  subgraph Produce["Produce"]
    Prod["7. Paid takes<br/>Exact prompt & references -> Quote -> Human Cap Approval -> Generate<br/>(Higgsfield / fal.ai / Kie AI / ElevenLabs)"]
  end
  subgraph Edit["Edit"]
    Cut["8. Picture, Sound & Captions<br/>One clip again, under its own quote & cap"]
    Panel["9. Review<br/>6 independent critics + pinned notes<br/>-> approved cut"]
  end
  subgraph Publish["Publish"]
    Out["10. Versions, Shorts & Export<br/>Rights check -> MP4 for each platform"]
  end

  Idea --> Pitch --> Merge --> Story
  Import --> Story
  Story --> Draw --> Tune --> Free --> Prod --> Cut --> Panel --> Out
```

1. **Script — Blind Multi-Vendor Writers' Room (`pitch` → `write`):** Enabled writers (e.g., Claude + ChatGPT + Gemini + Grok) write independently from the same brief, brand kit, and cast sheets, streaming partial JSON straight onto cards. The **Editor** merges the best beats into one script, locks any dialogue the user wrote verbatim, saves real alternate approaches per scene, and writes everything in one atomic, undoable change. All of it happens in Script, and the director goes on to Rough Cut when they are ready. A script they already have skips the writers and keeps every word.
2. **Rough Cut — Consistency-First Storyboard Drawing (`draw`):** Draws an empty set once per location before placing characters in it, attaches cast/product reference sheets, and passes clean + numbered markup frames when the user draws on a picture. Respects subscription usage windows automatically.
3. **Every room — Sandboxed Crew, Scoped `Desk`, & Real-Time UI Control (`crew` + UI SDK + `json-render`):**
   - Spins up an ephemeral loopback MCP proxy (`Desk`) locked to *one* project and an allowlist of studio tools—zero shell/file tools, zero spending approval. Every edit is signed, live over SSE, and undone with one `Ctrl/Cmd+Z`.
   - **Real-time UI awareness & control (`@ui-sdk/core/agent`):** Every interactive control in the studio registers with UI SDK primitives so the crew/voice agent receives a live structured `snapshot` of the current screen and can execute `act()` actions directly (navigate rooms, jump to scenes, play/pause, pick takes, mute tracks, open dialogs)—building straight toward a voice-only directing flow.
   - **Streaming GenUI (`@json-render/core` + `@json-render/react`):** The agent composes dynamic views (take comparisons, cost quotes, pitch diffs, character cards, onboarding steps) by streaming strict Zod-validated JSON patches (`SpecStream`) mapped to our tested component catalog—never arbitrary HTML/JSX.
4. **Behind every room — Unified `ModelRunner` & `Provider` Layer:**
   - **Providers are plugins.** `providers/registry.json` is the only list of providers: their names, what they can do, how they sign in, their models and their currency unit. Each has one adapter file. **Adding a provider is one registry entry and one adapter,** with no edits to the core, the API, the UI or the worker. All four read the registry.
   - **Money in the provider's own unit.** Quotes, caps and the ledger use what the provider charges in, such as credits or US dollars, and never add different units together. A metered API key also gets a **standing monthly cap**, and work that would go over it stops and asks.
   - **Subscription CLI Runners (First-Class):** `codex` (native binary + browser OAuth + subscription storyboard drawing), `claude` (official CLI + browser OAuth + guided Windows Git Bash check), `gemini` (official Gemini CLI via our bundled Node + Google OAuth).
   - **Direct API Runners:** OpenRouter (1-key multi-vendor), Anthropic, OpenAI, Google Gemini, xAI (Grok), and local Ollama / LM Studio—keys stored in OS Keychain.
   - **Paid Production Providers (`quote` / `submit` / `poll` / `fetch` / `cancel`):** Keep **Higgsfield** (in-app login) + add **`fal.ai`** (1 pay-per-use key covering Flux/Nano Banana/GPT-Image storyboard fallback *and* Kling/Veo/Seedance video takes) + direct **ElevenLabs** API key. **Kie AI** joins them on Track A as one more plugin.
5. **Produce — Locked Prompts & Paid Takes (`quote` → `generate`):** Each shot shows the exact prompt and references that will be sent, and to whom. A quote covers only that, and the director approves it with a cap. If a paid job's outcome is unknown, it is never submitted again.
6. **Edit — Picture, Sound, Captions & Review:** The cut, its mix and its captions are in one room with the panel of 5 critics, the pinned notes and the approval. Regenerating a clip is a paid take like any other, with its own quote and cap, and it makes a new version of the cut.
7. **Publish — Versions & Export:** The approved cut goes out in the shape and length each platform wants, or in part as a Short. Every file passes the rights check first. A Presentation goes through Rehearse and Export instead, and comes out as a PPTX or a PDF.

---

## 3. Progressive, Value-First Onboarding (With Animated Mascot)

Onboarding, training and setup are **one flow, on the user's own film**. Each step shows something of value before it asks for anything, and an account is asked for only at the step that needs it. There is no pre-made sample commercial to sit through. The onboarding of the app Dream is still our reference for a first run that teaches by doing.

**One steady split screen** holds all of it: calm guidance and inline keycaps (`Space`, `Enter ↵`, `1–4`, `⌥`/`Alt`) on the left (~45%), and a dark projection canvas on the right (~55%), where our animated meatball projector mascot, **The Projectionist**, projects the user's film out of his lens beam. FFmpeg and the chosen local models download in the background meanwhile.

| Step | What the user does | What it teaches | What it needs |
| :--- | :--- | :--- | :--- |
| **1. Start with a picture** | Keeps the default image or uploads one of their own. It becomes the first scene. | There is always a film | Nothing. The picture stays on this machine |
| **2. Change it, live** | Changes the line, title, framing or timing, and sees it on the canvas at once. | The rough cut is instant, local and free | **No LLM.** The app makes the change itself, in code |
| **3. Grow it to three scenes** | Connects an LLM and has it write 2 more scenes. | Writers and crew, and that one key takes back what they did | One LLM: a CLI that is already installed (found by itself), a one-click install and sign-in, an API key, or a local model |
| **4. Iterate on the rough cut** | Edits, reorders, talks or draws on a frame, and plays it again as often as they like. | Judge the film before paying for it | Local voices. The microphone only if they want it: *"Enabling your microphone won't start a recording"* |
| **5. Shoot the final take** | Connects **Higgsfield** or **`fal.ai`**, reads the exact prompt, and approves a quote and a cap. | Nothing is spent without a yes | A production account and an explicit approval. **`Skip for now` is always there** |

**Rules for every step:**

- **Skipping is never a dead end.** Steps 1 and 2 need no account. Without an LLM the user writes the next scenes, and without a production account the finished rough cut is the result. Skipped setup waits in Settings.
- **Before a picture or a word goes to a provider, the screen says what goes where.** Work in a `private` workspace stays on this machine, as everywhere else.
- **The prompt is locked before the quote.** The user sees the exact text and references, and that is what gets sent, unchanged. Editing it makes a new version, which needs a new quote and a new approval.
- **Local tools are one choice:** *Accept Recommended Defaults* or *Choose Models*, from the [catalog](#local-tools--model-catalog-m2).
- **What they made is kept.** The flow ends on Home, with their film as the first project, so there is no empty state.

---

## 4. Testing Strategy & Open-Source Engineering Standards (Blood + Tear)

To avoid the trap of **5,000 brittle mock unit tests that slow CI down while real features still break**, we build around a **Testing Trophy** + **Anomaly Blood's deterministic merge gate** + **`anomalyco/tear`**:

### A. The Testing Trophy
1. **Tier 1 — Real Full-Stack End-to-End User Flows (Primary CI Gate):**
   - Boot the **real compiled Rust API (SQLite) + real bundled worker + real React UI in Playwright** with deterministic fake AI/video adapters and test actual user workflows end-to-end:
     - **Onboarding & Tools Flow:** Fresh `alm/` directory → SHA-256 `tools/` download & verification → image changed live with no LLM → fake LLM adds 2 scenes → free edits to the rough cut → production skipped, and in a second run quoted, capped and approved, with exactly the locked prompt sent → studio home with the film kept.
     - **Core Film Loop:** Spoken/typed idea → blind parallel writers → editor merge → storyboard draw → edit text & force crash/reload (verify zero lost keystrokes) → local rough voices → FFmpeg MP4 render → **assert actual playable MP4 exact frame count & audio loudness**.
     - **Spending & Rights Safety:** Quote → human approval cap → paid take → simulated lost reply (`unknown`) → verify blocked duplicate charge; public export refuses explicitly blocked assets/characters and private workspaces.
     - **Cross-Platform Real Desktop Smoke Test:** Launch the real compiled Tauri binary on **`windows-latest`**, **`macos-latest`**, and **`ubuntu-latest`** → verify embedded API boot, UI render, and clean exit with **zero orphaned child processes**.
2. **Tier 2 — `anomalyco/tear` Deterministic Simulation & Property Tests (High-Risk State Machines Only):**
   - Run thousands of randomized, interleaved action & crash sequences with deterministic replay tokens on the four subsystems where subtle bugs are catastrophic:
     1. **Spending ledger & paid-job transitions** (Rust `crates/core` + SQLite)
     2. **IndexedDB outbox + multi-edit cut merge** (TypeScript `apps/web/src/store/merge`): no edit is lost
     3. **SQLite backup, corruption & recovery** (Rust + SQLite): crashes in the middle of a write, a backup or a restore, and files that are cut short or damaged
     4. **Worker job leases & crash/restart recovery** (TypeScript + SQLite)
3. **Tier 3 — Tiny Surgical Pure-Logic Unit Tests Only:**
   - Frame-rate math, filename sanitization, policy rules, schema parsers. **Explicit PR rule:** do not write mock-heavy unit tests for glue code or UI trivia; new features prove themselves via an E2E user flow test.

### B. Deterministic Merge Gate & OSS Governance
- **Blood-style `ci-merge-gate`:** Diff classifier maps changed paths to scope & risk (fails closed on unknown paths); Stage 1 builds Rust + Web + Worker once; Stage 2 fans out scoped checks (`clippy::pedantic -D warnings`, `cargo-deny`, TS strict, `tear` sims, Playwright E2E, Windows/Mac/Linux desktop builds) using **restore-only caches on PRs** and bounded runner concurrency (`maxWorkers=2`). **At most one macOS runner for each run:** everything that needs a Mac shares one job, because GitHub cancels jobs that wait too long for a second.
- **Branch protection on `main` from Day 1:** Require `ci-merge-gate`; no direct pushes.
- **Separated immutable releases (`.github/workflows/release.yml`):** Tag `vX.Y.Z` builds & signs Windows NSIS `.exe`, macOS `.dmg` + `.app.tar.gz`, Linux AppImage + `.deb` + AUR `PKGBUILD`, generates SHA-256 checksums + Tauri `latest.json`, and publishes to GitHub Releases.
- **OSS Community Hygiene:** `LICENSE` (MIT), demo-first `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, structured GitHub Issue Forms (`bug_report.yml`, which will accept the **Help → Export Redacted Diagnostics ZIP** that arrives in M4, and `feature_request.yml`), and PR template.

---

## 5. Phased Build Milestones (M0 → M5)

| Milestone | Scope | Exit Proof |
| :--- | :--- | :--- |
| **M0 — Clean Repo, Brand & CI Gate** | Start a clean public history in `spaghettisoft-hq/artificial-light-and-meatballs` (MIT), with the name, bundle ID, URL scheme and projector-beam art in place. No ties to any private machine, network or account; changes are signed by a generic `owner`; every project carries a `studio` or `private` workspace. Stand up `ci-merge-gate`, the public-hygiene check, branch protection, and OSS templates. | Clean repo passes `ci-merge-gate` on Linux, macOS, and Windows. |
| **M1 — Embedded SQLite + Single-Binary API** | Port the schema & Postgres-only SQL (`pg_advisory_xact_lock`, `jsonb_path_query`, `unnest`, `clock_timestamp`, `cross join lateral`) to `sqlx` SQLite (WAL). Add a per-launch loopback token. Embed Axum API inside Tauri on `127.0.0.1:0` serving bundled web dist. **Protect the director's work from data loss and corruption:** automatic rolling online backups (`VACUUM INTO` or the backup API), an integrity check at every start, and [safe recovery](#protecting-the-directors-work-m1). Add deterministic `tear` crash and corruption simulations for the web's IndexedDB outbox and cut merge, SQLite backup and recovery, the spending ledger, and job leases. | SQLite integration + all four `tear` simulations pass; a deliberately damaged database comes back from its newest whole backup with no paid job submitted twice; Tauri boots embedded API with zero external DB. |
| **M2 — Windows, macOS & Linux Runtime + `spaghettisoft/alm/tools/` Manager** | `#[cfg]` split `mac.rs`; cross-platform Tauri plugins (`single-instance`, `dialog`, `opener`, `CmdOrCtrl` menus, Windows/Mac/Linux updater, Windows filename sanitizer, Linux keyring fallback + Wayland/GStreamer handling). `#[cfg(unix)]` gate `apps/api`. Fix worker/engines on Windows & Linux (replace `sips`/`afconvert`, fix FFmpeg `concat` & `.exe`, `taskkill /T /F`, Windows env vars, Edge/Chrome detection). Bundle worker with `esbuild` + Node sidecar + SHA-256 `tools/` downloader. Replace the built-in Kokoro and Parakeet with the **[pluggable catalog of local tools and models](#local-tools--model-catalog-m2)**: *Accept Recommended Defaults*, *Choose Models*, and local TTS/STT models that users add. Drop `kokoro-js` and `@huggingface/transformers`, and with them the bundled LGPL `libvips` and GPL `espeak-ng`. | Real compiled Tauri app boots, renders a rough-cut MP4 end-to-end, and exits with zero orphan processes on **Windows, macOS, and Linux** runners. A second TTS model works from a catalog entry alone, and the bundle has no `libvips` or `espeak-ng` in it. |
| **M3 — Unified Provider Layer + UI SDK & `json-render` Agent Surface** | **Make providers plugins:** `providers/registry.json` is the single source of truth, with one adapter file for each provider, so a new one needs no edits anywhere else. Track money in each provider's own currency unit, and give metered API keys a standing monthly cap. Refactor agents behind `ModelRunner`: first-class managed CLI runners (`codex`, `claude` + Windows Git Bash helper, `gemini`) + direct API runners (OpenRouter, Anthropic, OpenAI, Gemini, xAI/Grok, Ollama) with OS Keychain storage. Add `fal.ai` (storyboard fallback + video takes), in-app Higgsfield login, and direct ElevenLabs API key. Migrate studio interactive controls to **Vercel Labs UI SDK (`@ui-sdk/core` + `/agent` `snapshot`/`act`)** and wire **`@json-render/core` + `/react`** (`defineCatalog` + `SpecStream`) for live agent-driven UI control and GenUI views. Enforce the `private` workspace as local-only: no cloud model or provider may read it. | Full-stack E2E passes: writers → storyboard → production quote/submit, **plus** voice/crew agent drives real UI controls via UI SDK `snapshot`/`act` and renders a live `json-render` component card. A fake provider is added with one registry entry and one adapter file and nothing else, and a metered key stops at its monthly cap. |
| **M4 — Value-First Onboarding, Animated Mascot & First Beta** | Build the [progressive onboarding, training and setup flow](#3-progressive-value-first-onboarding-with-animated-mascot) with the animated **Projectionist**: a default or uploaded image → a live change with no LLM → connect an LLM for 2 more scenes → iterate free on the rough cut → connect Higgsfield or `fal.ai` (or skip), approve a quote and cap, and send the exact locked prompt for the final take. Background downloads, inline mic priming, auto-detected CLIs, Help → Redacted Diagnostics ZIP, and `.github/workflows/release.yml`. | **Ship Windows `.exe` (+ Mac `.dmg` & Linux AppImage) to a small group of beta testers** and validate fresh download → onboarding → finished rough cut & video with zero terminal commands. |
| **M5 — Public Open-Source Launch Polish** | Apple Developer ID notarization + Windows Azure Trusted Signing (under **Spaghettisoft, LLC**), demo video in `README.md`, AUR `alm-bin` publish, verified `spaghettisoft.com` org badge, and public GitHub Releases auto-update test. | Clean Gatekeeper-approved `.dmg`, SmartScreen-clean `.exe`, and working Linux AppImage/AUR auto-updating from GitHub Releases. |

---

## 6. Post-M4 Structural Overhaul: Track A & Track B

After M4, two tracks give the studio its final shape. They can run side by side, and neither changes what the milestones above say. **Track A** rebuilds the rooms without any new engine. **Track B** builds the **ALM Engine** and picks the local audio models. The reasons are in [Decisions](decisions.md), and what each room has to feel like is in [Experience](experience.md).

### Track A — Non-Engine Structural Overhaul

| Part | What it brings |
| :--- | :--- |
| **Shell & routing** | Video / Film has `Script \| Rough Cut \| Produce \| Edit \| Publish`. Presentation has `Script \| Rough Cut \| Rehearse \| Export`. Image and Meme keep one room each. Old addresses redirect: `/write` → `/script`, `/board` → `/rough-cut`, `/production` → `/produce`, `/cut` → `/edit`, `/review` → `/edit?view=review` (`/rehearse` on a Presentation). The wire keeps `type: "commercial"` for Video / Film. |
| **Entry** | A new project asks what the director is making first. A Brand Kit can be attached, or a brief uploaded, right there. Both are optional. |
| **Script** | Two ways in: import a script (`.docx`, `.pdf`, `.fountain`, `.md`, `.txt`, or pasted) with every word kept, or build one from an idea with ALM. The writers and the editor's merge stay here. |
| **Rough Cut** | `Wall \| Outline \| Shots`, card-by-card tuning, Cast and Sets, Director framing (how close, from where, how it moves), and a 9:16 safe zone. The duplicate Script and Dialogue tabs go. |
| **Produce** | Shows how a card became its prompt and references, before anything is shot. Clips go out as `video_references` in full quality (except `silentOnly` clips, which keep sending only their audio-stripped proxy), and the locked prompt lists them. Kie AI is a new plugin: one registry entry and one adapter. |
| **Edit** | `Picture \| Sound \| Captions \| Review`. Review brings the critics, pinned notes, before and after, screening mode and approval. **Regenerate Clip** generates a fresh take under its own quote and cap and swaps it into the cut (making a new version if the cut is approved). |
| **Publish** | Presets for each platform, framing by hand with safe-zone overlays, a Shorts and clips extractor of its own, and rights-checked export, one file or a batch. |

### Track B — ALM Engine & Audio Bake-Off

- **ALM Previs Engine:** a 3D previs mode for each scene or shot, where the director places the camera and the people and sees the move before any take is paid for.
- **ALM Post-FX Engine:** fixes to a clip made in code on this machine, next to Regenerate Clip. What code can fix needs no new take.
- **Local audio bake-off:** candidate audio models that run on this machine are compared on the same material. The winners become the recommended defaults in the [catalog](#local-tools--model-catalog-m2), and pass its license check first. The catalog has the candidates that passed it, and the engine that runs them. They still have to be heard side by side, on real computers with their real weights.
- **Slice 6, which waits:** none of these needs a change to the engine.
  - **A ComfyUI of the director's own** is a pack with a `command`: one small program that speaks `engines/audio/runners/alm_protocol.py` on one side and to their ComfyUI on this machine on the other. It is never bundled.
  - **Vork** has no design yet. Whatever part of it is a model for sound goes in as one adapter in `engines/audio/adapters` and its entries in the catalog.
  - **Act-It-Out** has the sound half of its way in already: a `voice` job with the director's recording as its `referenceAudio`, and the yes that this takes, which only the director can give. The task `align` is there for when each word is said, and nothing does it yet.

### Where the Two Tracks Meet

Track A leaves three extension seams, and each works without the engine:

| Seam | What Track A ships | What Track B adds |
| :--- | :--- | :--- |
| **Rough Cut:** the mode of a scene or shot | Drawings and Director framing | 3D previs as one more mode |
| **Produce:** `video_references` | The director's own clips, in full quality (audio-stripped proxy for `silentOnly` clips) | Previs renders, sent the same way and listed in the same locked prompt |
| **Edit:** the actions on a clip | Regenerate Clip | Post-FX in code, as a new version that can be undone |
