# Third-party notices

Written by hand, for the parts whose license asks for more than the usual permissive notice. The complete list of packages and versions is in the lockfiles: `Cargo.lock`, `apps/desktop/src-tauri/Cargo.lock` and each `package-lock.json`. No installer is published yet. Before the first one, a full list with every license text has to be generated and shipped with it.

## Our own name and artwork

Everything in this repository that is ours is under the [MIT license](LICENSE), and that includes all code and build scripts in `brand/`. The name **Artificial Light and Meatballs** and **The Projectionist** marks, with the icons made from them, are trademarks of Spaghettisoft, LLC. **The MIT license grants no rights to those trademarks.** You may use them to refer to this project. If you publish a changed version, give it a name and an icon of its own.

## Used by the app

| What | License | What it asks of a release |
| --- | --- | --- |
| [sharp](https://github.com/lovell/sharp) | Apache-2.0 | Keep its license and notices. |
| [libvips](https://github.com/libvips/libvips) and the libraries in it, prebuilt as `@img/sharp-libvips-*` | LGPL-3.0-or-later | sharp links to it dynamically. **Ship it as a separate shared library that a user can replace**, with its license text and a way to its source. Never link it statically or pack it into another binary. The Windows and WebAssembly builds of sharp (`@img/sharp-win32-*`, `@img/sharp-wasm32`) carry it inside their own package, so look at those again before a Windows release. |
| [SQLite](https://sqlite.org), compiled into the server from the copy in [`libsqlite3-sys`](https://github.com/rusqlite/rusqlite) | SQLite is in the [public domain](https://sqlite.org/copyright.html). `libsqlite3-sys` is MIT | Nothing for SQLite. Keep the notice of `libsqlite3-sys`. |
| Hubot Sans, Mona Sans, JetBrains Mono and Bebas Neue, from [Fontsource](https://fontsource.org) | OFL-1.1 | The web build ships the font files. The license texts are in `apps/web/public/licenses` and go with them. |
| [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) Regular 2.304, unchanged, in `engines/fonts` | OFL-1.1 | Copyright 2020 The JetBrains Mono Project Authors. The worker writes the numbers on contact sheets with it, and FFmpeg can't read the web build's compressed copy. Ship `JetBrainsMono-OFL.txt` with it. |
| `cssparser`, `cssparser-macros`, `dtoa-short`, `option-ext` and `selectors` | MPL-2.0 | Rust crates that Tauri brings into the desktop app, unchanged. A release has to say where their source is: [crates.io](https://crates.io), at the versions in `apps/desktop/src-tauri/Cargo.lock`. A changed copy has to stay under MPL-2.0. `apps/desktop/src-tauri/deny.toml` allows this license there and nowhere else. |

## Used to build it

| What | License | Note |
| --- | --- | --- |
| [Lightning CSS](https://github.com/parcel-bundler/lightningcss) | MPL-2.0 | Vite uses it while building the web app. It is unchanged, and no part of it is in the result. |

## Models, downloaded to the user's machine

They are not in this repository or in an installer. `engines/voice/model.ts` pins each file by its SHA-256.

**Kokoro 82M** makes the scratch voices. [The model](https://huggingface.co/hexgrad/Kokoro-82M) by hexgrad and its [ONNX conversion](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX) are under Apache-2.0, and so is [`kokoro-js`](https://github.com/hexgrad/kokoro).

> **Check before bundling.** `kokoro-js` depends on [`phonemizer`](https://github.com/xenova/phonemizer.js). That package says Apache-2.0, but it contains a WebAssembly build of [eSpeak NG](https://github.com/espeak-ng/espeak-ng), which is under GPL-3.0-or-later. What that means for a release installer has to be settled before one includes it.

**Parakeet TDT 0.6B v3** listens to dictation. [The model](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) is by **NVIDIA**, under the [Creative Commons Attribution 4.0 International license (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/). ALM uses a [conversion to the GGUF family of formats](https://huggingface.co/ggml-org/parakeet-GGUF) by ggml-org, with its weights quantized to 8 bits. NVIDIA does not endorse ALM.

## Chromium headless shell

ALM draws titles, captions and slides with the Chrome, Edge or other Chromium that is installed, and brings none. Where there is none, it uses the one that Playwright gets: Playwright downloads [Chromium's headless shell](https://playwright.dev/docs/browsers#chromium-headless-shell) to the user's machine on demand, and it is not in this repository. [Chromium](https://www.chromium.org) is under the [BSD-3-Clause license](https://chromium.googlesource.com/chromium/src/+/HEAD/LICENSE), and the parts in it that come from others are under licenses of their own, which `chrome://credits` lists.

## FFmpeg and FFprobe

[FFmpeg](https://ffmpeg.org) is under LGPL-2.1-or-later or GPL-2.0-or-later, [depending on how it was built](https://ffmpeg.org/legal.html). **It is not in this repository, and it will not be bundled in an installer.** ALM runs it as a separate program. Today that is the one on the user's `PATH`, or in `ALM_FFMPEG_DIR`. From M2 on, the app can also download a build into `spaghettisoft/alm/tools/` when it is first needed, and has to say there which build it is, under which license, and where its source is.
