# Artificial Light and Meatballs — Architecture & Build Plan

> **This is where ALM is going, and most of it isn't built yet.** [Architecture](architecture.md) describes what is in the repository today, and the [milestones](#5-phased-build-milestones-m0--m5) say what lands when.

**Organization:** `spaghettisoft-hq` (Spaghettisoft, LLC)  
**Repository:** `spaghettisoft-hq/artificial-light-and-meatballs`  
**Binary / Bundle ID / URL Scheme / Data Dir:** `alm` · `com.spaghettisoft.alm` · `alm://` · `spaghettisoft/alm/` *(no spaces in our own names)*  
**License:** MIT (with on-demand FFmpeg & model downloads into `spaghettisoft/alm/tools/` on first run)  
**Independence:** Artificial Light and Meatballs is an independent open-source project and is not affiliated with OpenAI, Anthropic, Google, xAI, Higgsfield, fal.ai, or ElevenLabs. Users are responsible for complying with their providers' terms.  
**Target Platforms:** Windows 10/11 (`x64`), macOS 14+ (`arm64` + `x64`), Linux (`x64` — AppImage, `.deb`, AUR `alm-bin` for Arch/Omarchy)

---

## 1. Tech Stack & Standalone Architecture

At M0 the studio is **three separate parts**: a Rust API with Postgres, a Node worker with FFmpeg and the agent CLIs, and a thin macOS window around the web app.

The plan is to collapse all three into **one self-contained desktop app** for Windows, macOS, and Linux—no server, no Postgres install, and no terminal required—and rebuild the UI layer around **Vercel Labs UI SDK (`@ui-sdk/core`) + `json-render`** so the agent has real-time awareness and control over every screen, paving the way for a voice-first directing experience.

```mermaid
flowchart TB
  subgraph Desktop["Artificial Light and Meatballs (Tauri 2 Desktop App)"]
    UI["React 19 + TypeScript + Vite Studio UI<br/>UI SDK (@ui-sdk/core + /agent snapshot/act)<br/>json-render (@json-render/core + /react GenUI)<br/>IndexedDB crash-safe outbox + live film player"]
    Shell["Tauri 2 Rust Host<br/>Native window · OS Keychain (+ Linux file fallback)<br/>Auto-updater · First-run tools/ downloader · Process supervisor"]
    API["Embedded Studio API (Rust / Axum)<br/>127.0.0.1:ephemeral-port + per-launch session token<br/>Entity store · Revisions/Undo · Spending ledger · /mcp"]
    DB[("Embedded SQLite<br/>(WAL mode)")]
    Media[("Local Media Store<br/>Content-addressed SHA-256 blobs")]
    Worker["Managed Worker Sidecar (Bundled TS + Node 24)<br/>Runs jobs · Shares src/film with Web UI<br/>Drives UI SDK agent bridge & streams json-render specs"]
  end

  subgraph Tools["Space-Free spaghettisoft/alm/tools/ (Downloaded On-Demand, SHA-256 Verified)"]
    FFmpeg["FFmpeg + FFprobe<br/>Video/audio assembly"]
    Voice["Kokoro 82M (TTS)<br/>Parakeet 0.6B (STT)"]
    Browser["System Edge / Chrome / Chromium<br/>(via playwright-core)<br/>Titles, captions, slides"]
    CLIs["Official Subscription CLIs<br/>codex · claude · gemini · higgsfield"]
  end

  subgraph Cloud["External Providers (User's Own Accounts)"]
    Subs["Subscription Plans (First-Class)<br/>ChatGPT · Claude · Gemini"]
    APIs["Direct API Keys<br/>OpenRouter · OpenAI · Anthropic · Gemini · xAI (Grok) · Ollama"]
    Prod["Production Media<br/>Higgsfield · fal.ai · ElevenLabs"]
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

- **Windows:** `%LOCALAPPDATA%\spaghettisoft\alm\` (`tools\`, `data\studio.db`, `media\`, `cache\`)
- **macOS:** `~/Library/Application Support/spaghettisoft/alm/` (`tools/`, `data/studio.db`, `media/`, `cache/`)
- **Linux (XDG):** `~/.local/share/spaghettisoft/alm/` (`tools/`, `data/studio.db`, `media/`), `~/.config/spaghettisoft/alm/`, `~/.cache/spaghettisoft/alm/`

### Why Each Layer Earns Its Place

| Layer | Technology | Role & Cross-Platform Notes |
| :--- | :--- | :--- |
| **Desktop Host** | **Tauri 2 (Rust)** | Small installer (~40 MB), native OS WebView, signed auto-updater, OS Keychain (`keyring` crate with encrypted `0600` fallback on minimalist Linux setups like Omarchy/Hyprland when no Secret Service daemon runs), and clean process supervision. |
| **Core Domain** | **Rust (`crates/core`)** | Pure, IO-free business rules, state machines, merge semantics, spending caps, and rights checks. |
| **Local Studio API** | **Rust + Axum + SQLite (`sqlx`)** | Embedded inside the Tauri binary on `127.0.0.1:0` with a per-launch secret token. Owns the event-sourced entity store, full revision/undo history, spending safety ledger, content-addressed media store, SSE push, and local `/mcp`. |
| **Studio UI & Agent Surface** | **React 19 + TS + Vite + Vercel Labs UI SDK (`@ui-sdk/core`) + `json-render`** | Served locally from the embedded API (<1 ms load—so the old 90 KB web-budget objection to UI SDK no longer applies). **UI SDK (`@ui-sdk/core/agent`)** exposes live `snapshot` and `act` across every control so the voice/crew agent can see and operate the entire studio without DOM scraping. **`json-render` (`@json-render/core` + `/react`)** lets the agent stream safe, catalog-constrained GenUI views (`SpecStream` JSON patches) using our tested studio components. |
| **Worker & Engines** | **Bundled TS (`esbuild`) on bundled Node 24 sidecar** | Runs all creative, AI, voice, and render jobs off the UI thread. Imports the exact same `src/film` timeline math and card templates as the UI, so **preview is mathematically frame-identical to the rendered MP4**. |
| **Local Media & Voice** | **FFmpeg, Edge/Chrome/Chromium, Kokoro 82M, Parakeet 0.6B** | Keeps rough cuts, dictation, and final assembly **100% local and free**. Prebuilt Windows, macOS, and Linux binaries exist for `@fugood/whisper.node` (Parakeet), `onnxruntime-node` (Kokoro), and `sharp`. |

### Linux Support Notes (Omarchy / Arch / Wayland / X11)
- **WebKitGTK codecs:** Video playback on Linux uses GStreamer (`gst-libav`, `gst-plugins-good`, `gst-plugins-bad`). App checks codec availability on startup and prints an exact 1-line package hint (`pacman -S ...` / `apt install ...`) if missing.
- **Wayland / Hyprland (Omarchy):** Use standard Tauri window controls and `data-tauri-drag-region` instead of macOS `objc2` overlay hacks.
- **Headless browser for cards/slides:** Auto-detect system Chromium/Chrome/Brave/Edge on Linux; fall back to downloading Playwright's lightweight Chromium headless shell into `alm/tools/` only if none is installed.
- **Packaging:** GitHub Actions produces **AppImage**, **`.deb`**, and an **AUR `alm-bin` `PKGBUILD`** for Arch/Omarchy users.

### What Downloads Into `alm/tools/` On-Demand (All SHA-256 Verified)

| Tool / Model | Size | When It Downloads | Purpose |
| :--- | :--- | :--- | :--- |
| **FFmpeg + FFprobe** | ~80 MB | Silently during onboarding tour | Proxies, waveforms, audio mix, frame-exact MP4 assembly |
| **Kokoro 82M (ONNX)** | ~330 MB | Silently during onboarding tour | Free, fast, private local rough-cut voices |
| **Parakeet TDT 0.6B** | ~650 MB | Opt-in during onboarding (or on first mic press) | Free, private local speech-to-text dictation |
| **Official CLIs (`codex`, `claude`, `gemini`, `higgsfield`)** | ~20–80 MB each | Only when user connects that provider | First-class subscription sign-in with zero terminal friction |

---

## 2. How the Programmatic Ideation & Agent Pipeline Works

The studio does **not** hand an unconstrained coding agent the keys to your computer. Every creative action is a **deterministic, typed job** (`apps/worker/src/jobs/*`) where LLMs act as sandboxed specialists behind strict Zod schemas and an isolated per-run MCP proxy (`Desk`):

```mermaid
flowchart LR
  Idea["1. Idea<br/>(Typed or spoken via local Parakeet)"]
  Pitch["2. Writers' Room (pitch job)<br/>1–3 models write blind in parallel<br/>Streamed live via partial JSON"]
  Edit["3. Editor (write job)<br/>Synthesizes 1 script from all takes<br/>Preserves user's exact lines<br/>Saves alternate ways per scene"]
  Draw["4. Storyboard (draw job)<br/>Draws empty sets first for consistency<br/>Then frames w/ cast & product refs"]
  Tune["5. Interactive Review & Crew (crew job)<br/>Fast warm session for voice/markup notes<br/>Scoped MCP Desk for structured edits"]
  Rough["6. Free Rough Cut<br/>Local Kokoro voices + live timeline<br/>Judge the joke before spending $0.01"]
  Prod["7. Paid Production<br/>Quote -> Human Cap Approval -> Generate<br/>(Higgsfield / fal.ai / ElevenLabs)"]
  Panel["8. Screening Panel & Export<br/>6 independent critics -> MP4 / PPTX"]

  Idea --> Pitch --> Edit --> Draw --> Tune --> Rough --> Prod --> Panel
```

1. **Blind Multi-Vendor Writers' Room (`pitch` → `write`):** Enabled writers (e.g., Claude + ChatGPT + Gemini + Grok) write independently from the same brief, brand kit, and cast sheets, streaming partial JSON straight onto cards. The **Editor** merges the best beats into one script, locks any dialogue the user wrote verbatim, saves real alternate approaches per scene, and writes everything in one atomic, undoable change.
2. **Consistency-First Storyboard Drawing (`draw`):** Draws an empty set once per location before placing characters in it, attaches cast/product reference sheets, and passes clean + numbered markup frames when the user draws on a picture. Respects subscription usage windows automatically.
3. **Sandboxed Crew, Scoped `Desk`, & Real-Time UI Control (`crew` + UI SDK + `json-render`):**
   - Spins up an ephemeral loopback MCP proxy (`Desk`) locked to *one* project and an allowlist of studio tools—zero shell/file tools, zero spending approval. Every edit is signed, live over SSE, and undone with one `Ctrl/Cmd+Z`.
   - **Real-time UI awareness & control (`@ui-sdk/core/agent`):** Every interactive control in the studio registers with UI SDK primitives so the crew/voice agent receives a live structured `snapshot` of the current screen and can execute `act()` actions directly (navigate rooms, jump to scenes, play/pause, pick takes, mute tracks, open dialogs)—building straight toward a voice-only directing flow.
   - **Streaming GenUI (`@json-render/core` + `@json-render/react`):** The agent composes dynamic views (take comparisons, cost quotes, pitch diffs, character cards, onboarding steps) by streaming strict Zod-validated JSON patches (`SpecStream`) mapped to our tested component catalog—never arbitrary HTML/JSX.
4. **Unified `ModelRunner` & `Provider` Layer:**
   - **Subscription CLI Runners (First-Class):** `codex` (native binary + browser OAuth + subscription storyboard drawing), `claude` (official CLI + browser OAuth + guided Windows Git Bash check), `gemini` (official Gemini CLI via our bundled Node + Google OAuth).
   - **Direct API Runners:** OpenRouter (1-key multi-vendor), Anthropic, OpenAI, Google Gemini, xAI (Grok), and local Ollama / LM Studio—keys stored in OS Keychain.
   - **Paid Production Providers (`quote` / `submit` / `poll` / `fetch` / `cancel`):** Keep **Higgsfield** (in-app login) + add **`fal.ai`** (1 pay-per-use key covering Flux/Nano Banana/GPT-Image storyboard fallback *and* Kling/Veo/Seedance video takes) + direct **ElevenLabs** API key.

---

## 3. Dream-Inspired Interactive Onboarding Flow (With Animated Mascot)

The onboarding of the app Dream was our reference for a first run that teaches by doing. These are the patterns we take from it, adapted to a film studio.

### The Patterns, Adapted to ALM
- **One unwavering split-screen frame** across the entire onboarding: calm editorial guidance + inline keycaps (`Space`, `Enter ↵`, `1–4`, `⌥`/`Alt`) on the left (~45%); dark cinema projection canvas on the right (~55%) where **our animated meatball projector mascot, **The Projectionist**,** spins his reels and projects each interactive studio card out of his lens beam.
- **Playable Sample Commercial *Before* Account Setup (Background Downloads Running!):** The moment the app opens, FFmpeg + Kokoro voices begin downloading silently into `alm/tools/`. Meanwhile, the user spends 60–90 seconds directing one continuous 15-second sample commercial (with `Skip practice` always visible top-right):
  1. **The Hierarchy & Rough Cut First (`1/7`):** Shows **Product** (brand kit) → **Project** (3-scene storyboard) → press `[Space]` to watch the bundled rough cut (*"There is always a film—before you spend a single credit"*).
  2. **Swap a Punchline (`2/7`):** Press `Enter ↵` on a pre-filled alternate line; the timeline updates live with zero render wait.
  3. **Cast Continuity (`3/7`):** One character note sticks across every scene automatically.
  4. **Talk & Scribble on a Frame (`4/7`):** Primes real OS microphone permission inline (*"Enabling your microphone won't start a recording"* + `Skip for now`), lets the user hold `⌥`/`Alt` and say a sample note (or circle on the frame) with live editable transcript—zero stakes, nothing sent.
  5. **Quote-Before-Spend & Pick a Take (`5/7`):** Shows a sample quote cap (`"3 shots · 12 credits — Sample, $0 charged"`), approve with `Enter ↵`, then compare two synced takes with `1` / `2`.
  6. **Guest Screening & Batch Notes (`6/7`):** Export a guest screening page, one standalone bundle to hand to anyone (*"Guests watch it in their own browser, with no account and no connection to your studio"*), then review two sample timecoded notes and press `Send 2 notes to crew [Enter ↵]`.
  7. **You're Ready (`7/7`):** Completion receipt of what they just directed → `Set up my studio [Enter ↵]`.
- **4-Step Real Setup (After the Tour):**
  - **Step 1 of 4 — Writers & Crew (Auto-Detected First):** Silently scans for already-installed `claude`, `codex`, and `gemini` CLIs (`This computer · ✓ Ready`). Missing CLIs offer a 1-click **Install & Sign in** (downloads into `alm/tools/` + browser OAuth with live `● Waiting for sign-in` indicator + Windows Git Bash helper for Claude). `+ Add API key (OpenRouter, Grok, OpenAI, Anthropic, Gemini)` sits right below.
  - **Step 2 of 4 — Local Studio Engine:** Because downloads ran during the tour, most users immediately see `✓ FFmpeg ready` and `✓ Scratch voices ready` with a `▶ Audition` button, plus an opt-in toggle for Parakeet local dictation.
  - **Step 3 of 4 — Production Video & Voices (Optional):** Connect **Higgsfield** (2-step guided sign-in + live waiting dot) and/or **`fal.ai`** / **ElevenLabs** API keys. Bottom CTA starts as `Skip for now` and morphs into primary `Continue [Enter ↵]` once any provider connects.
  - **Step 4 of 4 — Create Your First Product (Zero Empty State):** Quick 1-field Product setup or `Start with a new idea right now [Enter ↵]` landing straight on Home with the Idea Box focused.

---

## 4. Testing Strategy & Open-Source Engineering Standards (Blood + Tear)

To avoid the trap of **5,000 brittle mock unit tests that slow CI down while real features still break**, we build around a **Testing Trophy** + **Anomaly Blood's deterministic merge gate** + **`anomalyco/tear`**:

### A. The Testing Trophy
1. **Tier 1 — Real Full-Stack End-to-End User Flows (Primary CI Gate):**
   - Boot the **real compiled Rust API (SQLite) + real bundled worker + real React UI in Playwright** with deterministic fake AI/video adapters and test actual user workflows end-to-end:
     - **Onboarding & Tools Flow:** Fresh `alm/` directory → playable tour → provider connection → SHA-256 `tools/` download & verification → studio home.
     - **Core Film Loop:** Spoken/typed idea → blind parallel writers → editor merge → storyboard draw → edit text & force crash/reload (verify zero lost keystrokes) → Kokoro rough voices → FFmpeg MP4 render → **assert actual playable MP4 exact frame count & audio loudness**.
     - **Spending & Rights Safety:** Quote → human approval cap → paid take → simulated lost reply (`unknown`) → verify blocked duplicate charge; public export refuses uncleared/temp assets.
     - **Cross-Platform Real Desktop Smoke Test:** Launch the real compiled Tauri binary on **`windows-latest`**, **`macos-latest`**, and **`ubuntu-latest`** → verify embedded API boot, UI render, and clean exit with **zero orphaned child processes**.
2. **Tier 2 — `anomalyco/tear` Deterministic Simulation & Property Tests (High-Risk State Machines Only):**
   - Run thousands of randomized, interleaved action & crash sequences with deterministic replay tokens on the three subsystems where subtle bugs are catastrophic:
     1. **Spending ledger & paid-job transitions** (Rust `crates/core` + SQLite)
     2. **IndexedDB outbox + multi-edit cut merge** (TypeScript `apps/web/src/store/merge`)
     3. **Worker job leases & crash/restart recovery** (TypeScript + SQLite)
3. **Tier 3 — Tiny Surgical Pure-Logic Unit Tests Only:**
   - Frame-rate math, filename sanitization, policy rules, schema parsers. **Explicit PR rule:** do not write mock-heavy unit tests for glue code or UI trivia; new features prove themselves via an E2E user flow test.

### B. Deterministic Merge Gate & OSS Governance
- **Blood-style `ci-merge-gate`:** Diff classifier maps changed paths to scope & risk (fails closed on unknown paths); Stage 1 builds Rust + Web + Worker once; Stage 2 fans out scoped checks (`clippy::pedantic -D warnings`, `cargo-deny`, TS strict, `tear` sims, Playwright E2E, Windows/Mac/Linux desktop builds) using **restore-only caches on PRs** and bounded runner concurrency (`maxWorkers=2`).
- **Branch protection on `main` from Day 1:** Require `ci-merge-gate`; no direct pushes.
- **Separated immutable releases (`.github/workflows/release.yml`):** Tag `vX.Y.Z` builds & signs Windows NSIS `.exe`, macOS `.dmg` + `.app.tar.gz`, Linux AppImage + `.deb` + AUR `PKGBUILD`, generates SHA-256 checksums + Tauri `latest.json`, and publishes to GitHub Releases.
- **OSS Community Hygiene:** `LICENSE` (MIT), demo-first `README.md`, `CONTRIBUTING.md`, `SECURITY.md`, structured GitHub Issue Forms (`bug_report.yml`, which will accept the **Help → Export Redacted Diagnostics ZIP** that arrives in M4, and `feature_request.yml`), and PR template.

---

## 5. Phased Build Milestones (M0 → M5)

| Milestone | Scope | Exit Proof |
| :--- | :--- | :--- |
| **M0 — Clean Repo, Brand & CI Gate** | Start a clean public history in `spaghettisoft-hq/artificial-light-and-meatballs` (MIT), with the name, bundle ID, URL scheme and projector-beam art in place. No ties to any private machine, network or account; changes are signed by a generic `owner`; every project carries a `studio` or `private` workspace. Stand up `ci-merge-gate`, the public-hygiene check, branch protection, and OSS templates. | Clean repo passes `ci-merge-gate` on Linux, macOS, and Windows. |
| **M1 — Embedded SQLite + Single-Binary API** | Port the schema & Postgres-only SQL (`pg_advisory_xact_lock`, `jsonb_path_query`, `unnest`, `clock_timestamp`, `cross join lateral`) to `sqlx` SQLite (WAL). Add a per-launch loopback token. Embed Axum API inside Tauri on `127.0.0.1:0` serving bundled web dist. Add `tear` invariants on spending ledger & job leases. | SQLite integration + `tear` simulations pass; Tauri boots embedded API with zero external DB. |
| **M2 — Windows, macOS & Linux Runtime + `spaghettisoft/alm/tools/` Manager** | `#[cfg]` split `mac.rs`; cross-platform Tauri plugins (`single-instance`, `dialog`, `opener`, `CmdOrCtrl` menus, Windows/Mac/Linux updater, Windows filename sanitizer, Linux keyring fallback + Wayland/GStreamer handling). `#[cfg(unix)]` gate `apps/api`. Fix worker/engines on Windows & Linux (replace `sips`/`afconvert`, fix FFmpeg `concat` & `.exe`, `taskkill /T /F`, Windows env vars, Edge/Chrome detection). Bundle worker with `esbuild` + Node sidecar + SHA-256 `tools/` downloader. | Real compiled Tauri app boots, renders a rough-cut MP4 end-to-end, and exits with zero orphan processes on **Windows, macOS, and Linux** runners. |
| **M3 — Unified Provider Layer + UI SDK & `json-render` Agent Surface** | Refactor agents behind `ModelRunner`: first-class managed CLI runners (`codex`, `claude` + Windows Git Bash helper, `gemini`) + direct API runners (OpenRouter, Anthropic, OpenAI, Gemini, xAI/Grok, Ollama) with OS Keychain storage. Add `fal.ai` (storyboard fallback + video takes), in-app Higgsfield login, and direct ElevenLabs API key. Migrate studio interactive controls to **Vercel Labs UI SDK (`@ui-sdk/core` + `/agent` `snapshot`/`act`)** and wire **`@json-render/core` + `/react`** (`defineCatalog` + `SpecStream`) for live agent-driven UI control and GenUI views. Enforce the `private` workspace as local-only: no cloud model or provider may read it. | Full-stack E2E passes: writers → storyboard → production quote/submit, **plus** voice/crew agent drives real UI controls via UI SDK `snapshot`/`act` and renders a live `json-render` component card. |
| **M4 — Dream-Inspired Onboarding, Animated Mascot & First Beta** | Build the split-screen playable sample-commercial onboarding with the animated **Projectionist**, background FFmpeg/Kokoro downloads, inline mic priming, auto-detected CLIs, Help → Redacted Diagnostics ZIP, and `.github/workflows/release.yml`. | **Ship Windows `.exe` (+ Mac `.dmg` & Linux AppImage) to a small group of beta testers** and validate fresh download → onboarding → finished rough cut & video with zero terminal commands. |
| **M5 — Public Open-Source Launch Polish** | Apple Developer ID notarization + Windows Azure Trusted Signing (under **Spaghettisoft, LLC**), demo video in `README.md`, AUR `alm-bin` publish, verified `spaghettisoft.com` org badge, and public GitHub Releases auto-update test. | Clean Gatekeeper-approved `.dmg`, SmartScreen-clean `.exe`, and working Linux AppImage/AUR auto-updating from GitHub Releases. |
