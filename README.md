<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="brand/readme/header-light.svg">
    <img src="brand/readme/header-dark.svg" alt="AI video shouldn’t be a slot machine. Artificial Light and Meatballs." width="100%">
  </picture>
</p>

<p align="center"><strong>An open-source AI film studio that runs on your own machine.</strong><br>Write with the AI plans you already have. Watch a rough cut that costs nothing. Pay for video once the scenes work.</p>

<p align="center"><img src="brand/readme/storyboard.webp" alt="The storyboard of a film in ALM, with a picture, a line and a camera for each scene, and the whole film under it" width="100%"></p>

<p align="center"><sub>One sentence, three writers, one editor, seven scenes. This is the app, with the demo film "Are You Eating?" in it, which we prepared beforehand.</sub></p>

## Download and install (Nightly)

> [!NOTE]
> **No stable release until version 1.0.** ALM is under active development and ships on the **Nightly** channel for now.

### **[Download the latest Nightly installer →](https://github.com/spaghettisoft-hq/artificial-light-and-meatballs/releases)**

- **macOS (Apple silicon, macOS 14+):** download the `.dmg`, drag **Artificial Light and Meatballs** into Applications, and open it.
- **Windows (x64):** download the `-setup.exe` installer.
- **Linux (x64):** download the `.AppImage` (auto-updates) or `.deb` (updates through your package manager).

**Turn on Nightly auto-updates:** after installing, open **Settings → Updates** and select **Nightly** (the app defaults to Stable, which has no published release until 1.0). You can also check manually anytime from the menu bar via **ALM → Check for Updates…**.

## Watch it before you pay for it

With most AI video you write a prompt, pull the lever and pay for whatever comes out. The joke is too slow, so you pull it again. Artificial Light and Meatballs (ALM) moves those tries into a rough cut that code makes on your machine. You find the story, the framing and the timing there, for nothing, and then buy the clips you already know you want.

| A film of 60 seconds, 12 shots | Clips you buy | Cost |
| --- | ---: | ---: |
| Straight to video, 12 tries for each shot | 144 | $169.92 |
| **Rough cut first, then shoot** | **15** | **$17.70** |

<sub>Kling 4 at 1080p through fal.ai, $0.235 a second in December 2026, with shots of five seconds and each clip rounded up to a whole cent. ALM's own shooting plan is one take for each shot, and a second for the few that matter most: one in four at most, or a single one in a film of fewer than four shots. What you save depends on how many clips you would have thrown away.</sub>

## How a film gets made

| | What happens | What it costs |
| --- | --- | --- |
| **1. Say the idea** | Type it, or hold ⌥ and talk. Speech becomes text on your machine. | Free |
| **2. Three writers, no peeking** | Up to three writers from different AI companies write it without seeing each other's work. An editor makes one script of the best parts. A line you keep stays word for word. | Your AI plan |
| **3. See the storyboard** | Every scene gets a picture, drawn from the same cast and places throughout. Draw on one and say what should change. | Your ChatGPT plan |
| **4. Watch the rough cut** | Local voices read the lines, and it plays from the first line you write. Nothing has to be rendered. | Free |
| **5. Then decide** | You see the exact prompts and a quote. If a provider ever charges more than that, ALM sends it nothing else until you've looked. Agents can ask for money, and only you can say yes. | A quote first |
| **6. Cut, review and export** | Takes land where their drawings were. Six critics look at the cut. Export video, slides, posters or captions. | The critics use your Claude and ChatGPT plans. Exporting is free |

Your projects and media stay on your computer, and only what you ask a provider to work on goes there. Agents work in the same studio as you, every change of theirs is signed, and undo takes back their edits.

## What it works with

| You pay with | For | Works with |
| --- | --- | --- |
| **Your plans** | Writing, notes and fixes. ChatGPT draws, too | Claude, ChatGPT and Gemini, through the official tools you're signed in to: Claude Code, Codex and Antigravity |
| **Your computer** | Rough cuts, voices, dictation and export | ALM's own tools |
| | Writing | Ollama and LM Studio |
| **Your API keys** | Writing, billed by use. ALM checks the estimate of every call against the monthly cap you set for that key | OpenAI, Anthropic, Gemini, Grok and OpenRouter |
| **Your credits** | Takes and pictures, after a quote. For now, Production picks from Higgsfield | Higgsfield and fal.ai |
| | Finished voices, after a quote | Higgsfield and ElevenLabs |

**Bring your own engine.** A provider of video, pictures or voices is an entry in [`providers/registry.json`](providers/registry.json), with its adapter's name in the list at the top, an adapter, and the line in [`registry.ts`](apps/worker/src/providers/registry.ts) that loads it. The adapter has a `probe`, which says for nothing whether it is ready, and five functions: `quote`, `submit`, `poll`, `fetch` and `cancel`. The approvals and the settings read the same list. Production still picks its models from Higgsfield, so for now another engine needs [its models there](apps/web/src/production/models/models.ts), too. [The worker's README](apps/worker/README.md#providers) has the rest.

## Where it is today

**Early. Nightly installers are available above, and there is no stable release until version 1.0.** See [the build plan](docs/build-plan.md) for what comes next:

| | macOS | Linux | Windows |
| --- | --- | --- | --- |
| **Core and web app** | Built and tested | Built and tested | Built and tested |
| **Server** (with its own SQLite database) | Works, and is part of the desktop app | Built and tested | Nightly build |
| **Worker** (voices, drawings, renders) | Works, and is part of the desktop app | Built and tested | Nightly build |
| **Desktop app** | Apple silicon (signed Nightly `.dmg`) | Nightly `.AppImage` and `.deb` | Nightly installer |
| **One app with nothing else to install** | Nightly available | Nightly available | Nightly available |

"Built and tested" means that CI does it for every change that touches it: on Linux and Windows before it is merged, and on a Mac once it is on `main`. The worker's own tests run on Linux, and CI tries the packaged one on all three. Outside macOS, iPhone photos (HEIC) need FFmpeg 8. The desktop app has the server in it, and the server makes its own SQLite file, so there is neither a server nor a database to install. M2 brings the desktop app to Windows and Linux.

## Try it

On macOS or Linux, with [mise](https://mise.jdx.dev), [Rust](https://rustup.rs) and FFmpeg installed (on macOS `ffmpeg-full`, see below):

```sh
git clone https://github.com/spaghettisoft-hq/artificial-light-and-meatballs.git
cd artificial-light-and-meatballs
mise trust && mise install
mise run dev
```

That is a demo. It prints an address, and behind it is a studio with two storyboards and a database of its own. **All of it is gone when you press Ctrl+C.** To keep what you make, [build the Mac app](apps/desktop/README.md#build), which has its films in `~/Library/Application Support/spaghettisoft/alm`.

**FFmpeg on macOS:** run `brew install ffmpeg-full`, then `export PATH="$(brew --prefix ffmpeg-full)/bin:$PATH"`. The plain `ffmpeg` formula lacks `zscale`, `drawtext` and `libwebp`, which ALM needs beside `libx264`.

<details>
<summary><strong>Without mise</strong></summary>

You need [Rust](https://rustup.rs), Node 24.18 or a newer 24, and FFmpeg.

```sh
npm --prefix apps/web ci
node scripts/dev-stack.mjs
```

</details>

The demo can't write, draw or speak without the worker. [Its README](apps/worker/README.md) says which accounts it can use, and has a fake provider to try everything for nothing:

```sh
npm --prefix engines ci && npm --prefix apps/worker ci
node engines/node_modules/playwright-core/cli.js install --only-shell chromium
node scripts/dev-stack.mjs --worker apps/worker/src/main.ts
```

## Read on

| | |
| --- | --- |
| [Build plan](docs/build-plan.md) | The architecture it is heading for, and the milestones |
| [Experience](docs/experience.md) | How it should feel, and the bar every screen must meet |
| [Architecture](docs/architecture.md) and [wire contract](docs/protocol.md) | How the parts fit together today, and what they say to each other |
| [Design](DESIGN.md) | The mark and the look |
| [Contributing](CONTRIBUTING.md) | Setup, tests and pull requests |
| [Security](SECURITY.md) | Report a vulnerability in private |

## License

The code is [MIT licensed](LICENSE). The name and The Projectionist are trademarks of Spaghettisoft, LLC. [Third-party notices](THIRD_PARTY_NOTICES.md) has the rest.

Artificial Light and Meatballs is an independent open-source project and is not affiliated with OpenAI, Anthropic, Google, xAI, Higgsfield, fal.ai, or ElevenLabs. Users are responsible for complying with their providers' terms.
