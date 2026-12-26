# Third-party notices

Written by hand, for the parts whose license asks for more than the usual permissive notice. The complete list of packages and versions is in the lockfiles: `Cargo.lock`, `apps/desktop/src-tauri/Cargo.lock` and each `package-lock.json`. No installer is published yet. Before the first one, a full list with every license text has to be generated and shipped with it.

## Our own name and artwork

Everything in this repository that is ours is under the [MIT license](LICENSE), and that includes all code and build scripts in `brand/`. The name **Artificial Light and Meatballs** and **The Projectionist** marks, with the icons made from them, are trademarks of Spaghettisoft, LLC. **The MIT license grants no rights to those trademarks.** You may use them to refer to this project. If you publish a changed version, give it a name and an icon of its own.

## Used by the app

| What | License | What it asks of a release |
| --- | --- | --- |
| [Node.js](https://github.com/nodejs/node) 24.18.1, the build from nodejs.org, unchanged | MIT | Copyright Node.js contributors. The desktop app carries it to run the worker. Ship its `LICENSE`, which also covers what is inside it, such as V8, OpenSSL and ICU. `apps/desktop/scripts/prepare-bundle.mjs` puts it beside the program. |
| [ONNX Runtime](https://github.com/microsoft/onnxruntime) by Microsoft, prebuilt in `onnxruntime-node` | MIT | Ship its `LICENSE` and `ThirdPartyNotices.txt`, which covers the libraries inside it. The npm package has neither, so take them from its repository at the same version. |
| [json-render](https://github.com/vercel-labs/json-render), as `@json-render/core` and `@json-render/react` | Apache-2.0 | Keep its license. The web build has it inside. |
| [three.js](https://github.com/mrdoob/three.js) 0.187.0 | MIT | Copyright © 2010-2026 three.js authors. The page that draws a previs has it inside, in the worker's bundle. `apps/worker/scripts/bundle.mjs` puts its `LICENSE` there, as `licenses/three.txt`. |
| [vgpu](https://github.com/vercel-labs/vgpu) 0.7.1, with `@vgpu/core`, `@vgpu/adapter-node` and `@vgpu/wgsl` | MIT | Copyright of its authors. The process that draws effects has it inside, in the worker's bundle. `apps/worker/scripts/bundle.mjs` puts each `LICENSE` into `licenses/`. |
| [Dawn](https://dawn.googlesource.com/dawn), prebuilt in [`webgpu`](https://github.com/dawn-gpu/node-webgpu) 0.4.0 | The package says MIT, and the license text in it is BSD-3-Clause | Copyright 2017-2025 The Dawn & Tint Authors. Ship its `LICENSE.md`, which is in the package. Its npm package also has Microsoft's `d3dcompiler_47.dll`, which `apps/desktop/scripts/prepare-bundle.mjs` leaves out, because Windows has one. |
| [SQLite](https://sqlite.org), compiled into the server from the copy in [`libsqlite3-sys`](https://github.com/rusqlite/rusqlite) | SQLite is in the [public domain](https://sqlite.org/copyright.html). `libsqlite3-sys` is MIT | Nothing for SQLite. Keep the notice of `libsqlite3-sys`. |
| The marks of the providers in Settings, from [Lobe Icons](https://github.com/lobehub/lobe-icons) 1.107.0 (`@lobehub/icons-static-svg`), and FFmpeg's from [Simple Icons](https://github.com/simple-icons/simple-icons) 15.0.0. Only the paths are copied, into `apps/web/src/settings/drawn.ts`, and no package is a dependency. `higgsfield.webp` there is the icon that Higgsfield uses for itself | MIT for Lobe Icons, CC0-1.0 for Simple Icons | Keep the copyright notice of Lobe Icons: Copyright (c) 2023 LobeHub. The marks themselves are trademarks of their owners, who don't endorse ALM. They only say whose account or model is meant. |
| Hubot Sans, Mona Sans, JetBrains Mono and Bebas Neue, from [Fontsource](https://fontsource.org) | OFL-1.1 | The web build ships the font files. The license texts are in `apps/web/public/licenses` and go with them. |
| [JetBrains Mono](https://github.com/JetBrains/JetBrainsMono) Regular 2.304, unchanged, in `engines/fonts` | OFL-1.1 | Copyright 2020 The JetBrains Mono Project Authors. The worker writes the numbers on contact sheets with it, and FFmpeg can't read the web build's compressed copy. Ship `JetBrainsMono-OFL.txt` with it. |
| `cssparser`, `cssparser-macros`, `dtoa-short`, `option-ext` and `selectors` | MPL-2.0 | Rust crates that Tauri brings into the desktop app, unchanged. A release has to say where their source is: [crates.io](https://crates.io), at the versions in `apps/desktop/src-tauri/Cargo.lock`. A changed copy has to stay under MPL-2.0. `apps/desktop/src-tauri/deny.toml` allows this license there and nowhere else. |

## Used to build it

| What | License | Note |
| --- | --- | --- |
| [Lightning CSS](https://github.com/parcel-bundler/lightningcss) | MPL-2.0 | Vite uses it while building the web app. It is unchanged, and no part of it is in the result. |

## On the website

| What | License | Note |
| --- | --- | --- |
| The logos in `apps/site/src/logos.ts` | The drawings are from [Lobe Icons](https://github.com/lobehub/lobe-icons), MIT, Copyright (c) 2023 LobeHub. `apps/site/public/licenses` has the text, which goes out with the page. Higgsfield's is after its own website | **The logos are trademarks of their owners.** They only say which tools ALM works with. The MIT license of this repository gives nobody a right to them. |
| The pictures and clips of "Are You Eating?" | Ours, under the license of this repository | Drawn with OpenAI's image model and moved with Kling, through accounts of Spaghettisoft, LLC. Nobody in them is real. |
| Hubot Sans, Mona Sans and JetBrains Mono, from [Fontsource](https://fontsource.org) | OFL-1.1 | `apps/site/public/licenses` has the text, which goes with the font files. |

## Models, downloaded to the user's machine

They are not in this repository or in an installer. `engines/tools/catalog.json` pins each file by its size and SHA-256, and names the license of its code, the license of its weights and where it comes from. Only the ones a person chose are downloaded, or the recommended ones.

**Kokoro 82M** makes the recommended scratch voices. [The model](https://huggingface.co/hexgrad/Kokoro-82M) by hexgrad and its [ONNX conversion](https://huggingface.co/onnx-community/Kokoro-82M-v1.0-ONNX) by onnx-community are under Apache-2.0.

**Parakeet TDT 0.6B v3** listens too. It was the recommended model for dictation until Whisper took its place. [The model](https://huggingface.co/nvidia/parakeet-tdt-0.6b-v3) is by **NVIDIA**, under the [Creative Commons Attribution 4.0 International license (CC BY 4.0)](https://creativecommons.org/licenses/by/4.0/). ALM uses a [conversion to the GGUF family of formats](https://huggingface.co/ggml-org/parakeet-GGUF) by ggml-org, with its weights quantized to 8 bits. NVIDIA does not endorse ALM.

**Whisper** by OpenAI is the recommended model for dictation. [Whisper base](https://huggingface.co/openai/whisper-base) is under Apache-2.0 and [Whisper large-v3-turbo](https://huggingface.co/openai/whisper-large-v3-turbo) under MIT. ALM uses [conversions](https://huggingface.co/ggerganov/whisper.cpp) by ggml-org, with their weights quantized.

**Piper** also speaks. Its [VCTK voice](https://huggingface.co/rhasspy/piper-voices/tree/main/en/en_GB/vctk/medium) was made from the CSTR VCTK Corpus by the University of Edinburgh and from Hi-Fi TTS, both under [CC BY 4.0](https://creativecommons.org/licenses/by/4.0/). ALM runs it on ONNX Runtime and uses no code from Piper.

These run in a Python that the user brings, with their makers' own packages in it. ALM has a small program for each and ships none of that code.

| Model | By | Code | Weights | ALM picks it by itself |
| --- | --- | --- | --- | --- |
| [Chatterbox Turbo](https://huggingface.co/mlx-community/chatterbox-turbo-8bit) | Resemble AI, converted by mlx-community | MIT | MIT | Yes |
| [Qwen3-TTS 1.7B CustomVoice](https://huggingface.co/mlx-community/Qwen3-TTS-12Hz-1.7B-CustomVoice-8bit) | Qwen, converted by mlx-community | MIT | Apache-2.0 | Yes |
| [VoxCPM2](https://huggingface.co/mlx-community/VoxCPM2-8bit) | OpenBMB, converted by mlx-community | MIT | Apache-2.0 | Yes |
| [ACE-Step 1.5](https://huggingface.co/ACE-Music/Ace-Step1.5) | ACE Studio and StepFun | MIT | MIT | Yes |
| [HeartMuLa](https://huggingface.co/HeartMuLa/HeartMuLa-oss-3B) | The HeartMuLa team | Apache-2.0 | Apache-2.0 | No |
| [MOSS-SoundEffect v2.0](https://huggingface.co/OpenMOSS-Team/MOSS-SoundEffect-v2.0) | OpenMOSS and MOSS AI | Apache-2.0 | Apache-2.0 | Yes |
| [MuseTalk 1.5](https://huggingface.co/TMElyralab/MuseTalk) | Tencent Music Entertainment | MIT | MIT | Yes |
| [LatentSync 1.6](https://huggingface.co/ByteDance/LatentSync-1.6) | ByteDance | Apache-2.0 | CreativeML OpenRAIL++-M | No |
| [DiffRhythm 2](https://huggingface.co/ASLP-lab/DiffRhythm2) | ASLP Lab and Xiaomi | Apache-2.0 | Apache-2.0, with MuQ-MuLan under CC BY-NC 4.0 beside it | No, and its sounds stay out of a public film |

## eSpeak NG

[eSpeak NG](https://github.com/espeak-ng/espeak-ng) tells Kokoro and Piper how words sound. It is under GPL-3.0-or-later. **It is not in this repository, and it must not be bundled in an installer.** The [`phonemizer`](https://github.com/xenova/phonemizer.js) package by Xenova has it, built for WebAssembly. That package says Apache-2.0, but the eSpeak NG in it stays under the GPL. ALM downloads it into `spaghettisoft/alm/tools/` along with a voice that needs it, and runs it as a separate program that takes text and returns phonemes.

## Chromium headless shell

ALM draws titles, captions and slides with the Chrome, Edge or other Chromium that is installed, and brings none. Where there is none, it uses the one that Playwright gets: Playwright downloads [Chromium's headless shell](https://playwright.dev/docs/browsers#chromium-headless-shell) to the user's machine on demand, and it is not in this repository. [Chromium](https://www.chromium.org) is under the [BSD-3-Clause license](https://chromium.googlesource.com/chromium/src/+/HEAD/LICENSE), and the parts in it that come from others are under licenses of their own, which `chrome://credits` lists.

## FFmpeg and FFprobe

[FFmpeg](https://ffmpeg.org) is under LGPL-2.1-or-later or GPL-2.0-or-later, [depending on how it was built](https://ffmpeg.org/legal.html). **It is not in this repository, and it will not be bundled in an installer.** ALM runs it as a separate program. Today that is the one on the user's `PATH`, or in `ALM_FFMPEG_DIR`. From M2 on, the app can also download a build into `spaghettisoft/alm/tools/` when it is first needed, and has to say there which build it is, under which license, and where its source is.
