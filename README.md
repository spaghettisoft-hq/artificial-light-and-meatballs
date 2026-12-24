<p align="center">
  <picture>
    <source media="(prefers-color-scheme: light)" srcset="brand/mark/c/lockup-light.svg">
    <img src="brand/mark/c/lockup.svg" alt="Artificial Light and Meatballs" width="720">
  </picture>
</p>

<p align="center"><strong>An open-source AI film studio that runs on your own machine.</strong><br>From one line of an idea to a script, a storyboard, a rough cut and a finished film.</p>

## Watch it before you pay for it

Most AI video tools charge first and show you later whether the idea was any good. Artificial Light and Meatballs (ALM) turns that around:

1. **Say the idea,** typed or spoken. Up to three writers from different AI companies write it without seeing each other's work, and an editor makes one script of the best parts.
2. **See the storyboard.** Every scene gets a picture, with the same faces and places throughout. Draw on one and say what should change.
3. **Watch the rough cut.** Local voices read the lines, and it plays from the first line you write. Nothing has to be rendered, and it costs no credits.
4. **Then decide what to shoot.** You see a quote and set a cap. Until you say yes, nothing is spent.
5. **Cut, review and export** to video, slides, posters or captions.

It uses the subscriptions and accounts you already have. Your projects and media stay on your computer, and only what you ask a provider to work on goes there. Agents work in the same studio as you, every change of theirs is marked, and one key takes it back.

## Where it is today

**Early. There is no installer yet,** and running it takes a terminal. This is M0 of [the build plan](docs/build-plan.md):

| | macOS | Linux | Windows |
| --- | --- | --- | --- |
| **Core and web app** | Built and tested | Built and tested | Built and tested |
| **Server** (needs Postgres 18) | Works | Built and tested | M2 |
| **Worker** (voices, drawings, renders) | Built and tested | Partly works, M2 finishes it | M2 |
| **Desktop app** | Apple silicon, from source | M2 | M2 |
| **One app with nothing else to install** | M1 to M2 | M1 to M2 | M1 to M2 |

"Built and tested" means that CI does it for every change that touches it. Until M2, CI runs the worker only on macOS. On Linux, iPhone photos (HEIC), Apple sounds (CAF) and some pictures don't work yet. M1 replaces Postgres with a database inside the app, and M2 brings the desktop app to Windows and Linux.

## Try it

On macOS or Linux, with [mise](https://mise.jdx.dev), [Rust](https://rustup.rs), Postgres 18 and FFmpeg installed (on macOS `ffmpeg-full`, see below):

```sh
git clone https://github.com/spaghettisoft-hq/artificial-light-and-meatballs.git
cd artificial-light-and-meatballs
mise trust && mise install
mise run dev
```

It prints an address. Behind it is a studio with two demo storyboards and a database of its own, and all of it is gone when you press Ctrl+C.

**FFmpeg on macOS:** run `brew install ffmpeg-full`, then `export PATH="$(brew --prefix ffmpeg-full)/bin:$PATH"`. The plain `ffmpeg` formula lacks `zscale`, `drawtext` and `libwebp`, which ALM needs beside `libx264`.

<details>
<summary><strong>Without mise</strong></summary>

You need [Rust](https://rustup.rs), Node 24.18 or a newer 24, Postgres 18 and FFmpeg. Postgres doesn't have to run, because ALM starts a private one. If it isn't found, set `ALM_POSTGRES_BIN` to its `bin` folder.

```sh
npm --prefix apps/web ci
node scripts/dev-stack.mjs
```

</details>

To write, draw and speak, it also needs the worker. [Its README](apps/worker/README.md) says which accounts it can use, and has a fake provider to try everything for nothing:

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
