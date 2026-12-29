# Worker

Claims jobs from the ALM API and does the heavy work: small copies of media, scratch voices, renders, paid takes, and everything the writers, the crew and the screening panel do. It only calls out, and keeps nothing that can't be made again.

```sh
node apps/worker/src/main.ts                              # for the ALM app that is open on this computer
node scripts/dev-stack.mjs --worker apps/worker/src/main.ts   # with everything else, throwaway
npm --prefix apps/worker test
```

There is no build while you work on it. Node 24 runs the TypeScript, and `src/resolve.ts` lets it read `apps/web/src` as it is. So **code the worker imports, such as `apps/web/src/film` and `apps/web/src/protocol`, may only use TypeScript that Node can remove**: no `enum`, and no `private` in constructor parameters. `npm run typecheck` here catches it.

| Setting | Meaning |
| --- | --- |
| `ALM_SESSION_FILE` | The `session.json` of the running server, which says where it is and lets the worker in as an agent. The desktop app's by default, or the one in `ALM_DATA_DIR`. The worker reads it before each request, so ALM may start again at any time, and jobs go on. |
| `ALM_WORKER_NAME` | How its changes are signed. The machine's name by default. |
| `ALM_WORK_DIR` | Cache and files in progress. `work` in ALM's folder by default. |
| `ALM_CONCURRENCY` | Slots by job type, such as `derive=2,voice=1`. 0 turns a type off. |
| `ALM_CACHE_GB` | Most disk the cache keeps, 30 by default. |
| `ALM_DRAIN_SECONDS` | How long running jobs get after SIGTERM, 120 by default. |
| `ALM_HIGGSFIELD` | The Higgsfield CLI, signed in as the director. `higgsfield` on the `PATH` by default. |
| `ALM_CONFIRMED_PROVIDERS` | Providers whose terms the director said allow a commercial, with commas. None by default. `codex` stands for the drawings of ChatGPT, and `google` for those of Gemini. A paid clip that starts from one is no freer than the drawing. |
| `ALM_DRAW_UNTIL` | How many percent of the subscription that draws may be used, by anybody, before drawings wait. 80 by default. |
| `ALM_FFMPEG_DIR` | The folder with `ffmpeg` and `ffprobe`. By default the build that ALM installed in `ALM_TOOLS_DIR`, and then the `PATH`. |
| `ALM_BROWSER_PATH` | The Chrome, Edge or other Chromium that draws titles, captions, slides and shots in rough 3D. Without it: Edge and then Chrome on Windows, Chrome and then Edge on a Mac, Chrome, Chromium, Brave and then Edge on Linux, and Playwright's own where none of them starts. `engines/browser.ts` has the list. |
| `ALM_TOOLS_DIR` | The programs and voice models ALM downloads, and which of them were chosen. `tools` in ALM's folder by default. The worker installs there what the director asks for in Settings, and the server has to have the same one. |
| `ALM_AGENTS_DIR` | The folder with the agents' prompts. `agents` in the repository or in the bundle by default. |
| `ALM_STAGE_DIR` | The page that draws cards and stills, already built. By default the one in the bundle, and from source it is built at the start. |
| `ALM_PREVIS_DIR` | The same for the page that draws in rough 3D. |
| `ALM_FX_DEVICE` | `cpu` draws effects without the graphics card, for one whose driver doesn't get them right. |
| `ALM_SUPERVISED` | `1` does the same as `--supervised`: the worker belongs to the app that started it. See below. |
| `ALM_MODEL_DIR` | The older name of `ALM_TOOLS_DIR`. It counts when that one isn't set. |

ALM's folder is `%LOCALAPPDATA%\spaghettisoft\alm` on Windows, `~/Library/Application Support/spaghettisoft/alm` on a Mac, and `$XDG_DATA_HOME/spaghettisoft/alm` (`~/.local/share/spaghettisoft/alm`) on Linux. `engines/paths.ts` knows them all.

The voice models are a gigabyte. Neither starting the worker nor a job downloads them: only `node engines/voice/install.ts` does. A job that needs one that isn't there fails and says so. Some models also need a pack, which is a Python or a program that the director puts there: [the wire contract](../../docs/protocol.md#tools-on-this-computer) says how. ALM never installs one. Models from before the catalog, in `~/.local/share/spaghettisoft/alm/models`, aren't used any more and can be deleted.

## The bundle

`npm --prefix apps/worker run bundle` builds what the desktop app ships into `apps/worker/dist/bundle`, or into another folder with `-- --out <folder>`. A plain Node 24 runs its `main.js`, without the source, `resolve.ts` or esbuild.

| In it | What it is |
| --- | --- |
| `main.js`, `tts-child.js`, `stt-child.js`, `phonemes-child.js`, `postfx-child.js` | The worker and the processes it starts. They share the `chunk-*.js` files, so all of them have to stay in one folder. |
| `adapter-*.js` | One for each kind of model, from `engines/audio/adapters`. A model in the catalog names the one that runs it. |
| `runners/` | ALM's side of the models that run in the director's own Python. `alm_protocol.py` says how the two talk. |
| `stage/` | The page that draws cards and stills, already built. |
| `previs/` | The page that draws in rough 3D, already built, with three.js in it. |
| `licenses/` | The licenses of what is inside these files: three.js in `previs/`, and vgpu in `postfx-child.js`. |
| `fonts/`, `tools/catalog.json`, `agents/` | Copies from the source. |
| `.alm-worker-bundle` | Says that `scripts/bundle.mjs` made this folder. The script only empties a folder that has it. |
| `package.json` | Its `dependencies` are the packages that have to be installed next to it, with their exact versions: `playwright-core`, `onnxruntime-node`, `@fugood/whisper.node` and `webgpu`. |

A file the worker reads at run time goes through `shipped()` in `engines/shipped.ts`, and `scripts/bundle.mjs` copies it. `test/bundle.test.ts` runs the bundle far away from the source.

## Under the desktop app

With `--supervised` the worker and the app that started it talk in JSON lines. Everything else that the worker prints goes to its error output.

| Direction | Message | Meaning |
| --- | --- | --- |
| Worker | `{"type":"hello","pid":1}` | It is there. It has done nothing yet and started nothing, so on Windows the app can put it in a Job Object first. |
| App | `{"type":"start"}` | Get to work. |
| Worker | `{"type":"group","pid":2,"state":"started"}` | It started a program that leads a process group, such as a model's CLI or a voice. If the worker crashes, the app has to stop that group. |
| Worker | `{"type":"group","pid":2,"state":"stopped"}` | Nobody is left in that group. |
| Worker | `{"type":"secret","id":"1","slot":"openai"}` | It needs the API key in this slot of the registry. |
| App | `{"type":"secret","id":"1","value":"sk-…"}` | The key, or null when there is none. This is the only way a key gets here. `src/providers/secrets.ts` has the worker's side. |
| App | `{"type":"stop"}` | Take no more jobs, finish the running ones within `ALM_DRAIN_SECONDS`, and exit with 0. Before `start` it exits at once. |

When its input closes or breaks without a `stop`, the app is gone. The worker then takes no more jobs, stops every program it started, and exits with 0 at once. After a `stop` a closed input means nothing, so a job that is being paid for still gets its time. When the worker exits, all its groups have been stopped, also those without a last message.

## Add a job type

Write one file in `src/jobs` that exports `defineJob({ type, slots, input, result, run })`, and list it in `src/jobs/index.ts`. `run(ctx, input)` gets everything it may use from `ctx`: `library` to read entities, `writes` to change them, `files` to move media, `folder` for its own files, `signal` to stop, and `progress`.

- Write results through `files` and `writes` first. The report comes after `run` returns.
- A job can run twice, because a crash queues it again. Give each write its own name in `ctx.writes.edit(name, …)` and `change(name, …)`, and `ctx.writes.idFor(name)` for a new entity. The second run then repeats the first instead of adding to it.
- A job that ends at an endpoint of its own, such as a paid one, sets `endsItself` and calls it through `ctx.http`. It calls `ctx.handOver()` right before the step that can't be taken back. Until then the worker reports a failure through `endsItself.failed`. After that it only keeps the lease.
- Throw `JobError` with a plain sentence when a person can do something about it. Any other error shows a general message and logs the details.

## Providers

`providers/registry.json` lists everybody ALM can work with, and each has an adapter in `src/providers/adapters`. `registry.ts` loads them, and `test/adapters.test.ts` runs each one against a fake of its tool.

- **Ask what somebody can do, never who they are.** `hasCapability(id, "images")` decides who is shown pictures, because Antigravity can't be. `play` in `src/agents/models.ts` refuses to give a part to somebody who can't do what it needs.
- **A model** needs `run`, one question and its answer. `openSession` is for a tool that can stay open, as Claude does. `src/agents/session.ts` holds the conversation for everybody else: each question is a new run that hears the last twelve turns, one after another.
- **`probe` is free** and says who is signed in. The worker looks at the tools, at Higgsfield and at the programs on this machine now and then. It never looks at an API by itself, because asking for its key may ask the director to unlock their keychain.
- **An API over HTTP** gets its key right before each call, from `with-key.ts`, which asks `secrets.ts`. Never pass a key in any other way. Each call that is paid by use goes through `meter.ts`: `metered/reserve` before it and `metered/settle` after it, as `docs/protocol.md` says. Whoever asks says in `call` which one it is, with a `step` that is the same when the job runs again after a crash, or nothing is sent. When ALM says no, `MeterRefused` ends it there, and nobody stands in. `http-llm.ts` does that for all of them and sends nothing without a meter or without a price in `billing.prices`. When a model gets a new price, change it there. `src/agents/ask.ts` asks a metered one only once. `openai-compatible.ts` speaks to everybody who copies OpenAI's chat completions, so one more of those is only an entry, with what it does differently in `http.dialect`. `http-llm.ts` holds what all of them share: where a key may go, errors without the key in them, and never asking twice. None of them can use ALM's tools yet, so their entries don't say `tools`.
- **A free drawing** goes through `drawWith` in `drawing.ts` (or `drawFrame` in `agents/draw.ts` for characters and test pictures), which refuses whoever costs money, can't draw or has to stay out of this job. An adapter says with its picture what the picture may be used for. One more who draws for nothing is an entry and an adapter with a `draw`, as `test/drawing.test.ts` shows.
- **A job that stays here** runs inside `stayingHere` in `local.ts`, which the runner does when a claim has `local`. In it `adapterFor`, `providerOf`, `drawWith` and `drawFrame` refuse everybody outside, and `whoAnswers` in `src/agents/models.ts` gives every part to the model on this machine. So a new way to reach somebody outside needs a `checkStays` of its own. `test/local.test.ts` tries them all.
- **Names.** In the settings, on drafts and in the worker's report, `anthropic` and `openai` are the tools that are `claude` and `codex` in the registry. The APIs that cost money are `anthropic` and `openai` in the registry, and `anthropic-api` and `openai-api` there. `src/providers/legacy.ts` is the only place that goes from one to the other. `docs/protocol.md` has the table.

`src/providers` also holds everybody who can be paid. `provider.ts` is the one interface: quote, submit, poll, fetch, cancel. `jobs/quote.ts` and `jobs/generate.ts` know nothing about any of them. `test/providers.test.ts` makes every adapter keep the same promises.

- **`NotSent` means the provider certainly has nothing.** Any other error from `submit` may have cost credits, so the job turns `unknown` and waits for the director. Never catch one and try again.
- **No exit code proves that.** Higgsfield's CLI can take a job, print its id and then fail. ALM follows an id wherever it finds exactly one. Only the sentences in `NOTHING_BOUGHT` count as a no. So does a CLI that never started, because it is missing or may not be run.
- A recipe's `params` holds the model's own settings by its own names, such as `duration` or `resolution`. `params.roles` says what each reference is for, by asset id: `{ "<assetId>": "start_image" }`. Only settings and values in `models/catalogue.json` go out, because the CLI uploads any file whose path it is given.
- Pictures and clips go out as their small copy, never the original. That is enough for a frame, and it doesn't carry a photo's location.
- **Charges.** Higgsfield's transactions don't name the job. `charge.ts` pairs every job of a model with every charge near it, and believes the result only when there is one way to do it. Anything else is `unknown`. So jobs go out one after another with six seconds between them, and each charge, which comes within a second or so, can only be for one of them. Up to three are then in the works together. Other work on the same account at the same moment costs certainty.
- A finished take is kept even when its cost is unclear. Its take has the `assetId` and stays `waiting`.
- **Rights.** A take is `unknown`, which keeps it out of public exports, until the director says that the provider's terms allow a commercial. Then set `ALM_CONFIRMED_PROVIDERS=higgsfield` when you start the worker. It counts for takes made after that.
- **fal.ai and ElevenLabs** work once the director has entered their key. Production still picks its models from Higgsfield's catalogue, so only a quote that somebody else asks for goes to them. Higgsfield sells voices, music and effects too. A quote item with a `beatId` is a voice for that line, from either of the two that speak.
- **What fal.ai costs** is in `providers/registry.json`, next to the settings a recipe may use, and its amounts are US cents. Clips have a price per second. Pictures are billed by the token, so their quote is an estimate with room for the model's thinking. The real charge comes from fal's billing events. They need a key with the preset `FULL`, or one with `billing:usage:read`, `auth:keys:read` and `account:users:read` besides `API`. With any other key each job ends `unknown` and waits for the director.

To see all of it for nothing, run the stack with a fake provider. A prompt with `[overcharge]`, `[lost]`, `[refund]`, `[refuse]`, `[fail]` or `[uncertain]` makes it misbehave, and `[dies sent]` kills the worker there.

```sh
ALM_FAKE_SECONDS=12 node scripts/dev-stack.mjs --worker apps/worker/test/fake-worker.ts
```

## How a render works

`engines/cut` takes the player's own `Film`. Each segment becomes a file of its own, named by everything that decides how it looks. FFmpeg reads clips. Chromium draws stills and cards with the player's own layers, one numbered frame at a time. The sections are then joined without encoding again, so a new title changes only its own frames. Raise `ENGINE` in `render.ts` when the way sections are made changes. A new version of the browser or of FFmpeg changes the names by itself.

iPhone photos (HEIC) and Apple sounds (CAF) are opened by macOS on a Mac, and by FFmpeg elsewhere. FFmpeg reads HEIC from version 8 on. `engines/media/photo.ts` checks that a photo came out whole and upright, and when it didn't, the director is asked for a JPEG or PNG.

`engines/slides` makes a PowerPoint file or a PDF of a talk. `plan.ts` cuts the film at its clicks. `draw.ts` draws each slide with the same page as a render, once without its words, and measures where the words were. `pptx.ts` puts them back as text. `test/slides.test.ts` draws each slide again from nothing but the file and compares it with the frame.

`export` makes several files from one version of a cut. A `picture` preset skips FFmpeg: `engines/cut/still.ts` draws the first section in Chromium and takes a PNG, a JPG or a PDF of it. An SVG logo goes in as the large copy that `derive` made of it. `production.ts` holds what both share, and lets only one of them draw at a time. A render that finishes after the cut changed is made again, because the API attaches it only to the version it shows.

## How a previs works

`engines/previs` films a shot in rough 3D. `solver.ts` works out where everything stands, where the camera is on every frame and what won't look right, and asks nobody for anything. `page/` draws that with three.js, and `runner.ts` has a browser of its own do it. The figures, their motions, the rooms and the smoke are all made in code.

**The code in a previs may be from a model, so it gets nothing.** `launchPrevisBrowser()` in `engines/browser.ts` always keeps Chromium's sandbox, and there is no way to start it without. The page has no cookies, no storage of anybody's, no workers and no network, and the browser with everything it started is killed at a limit, when nothing happens for a minute, and when the job is cancelled. That limit holds for everything from the start of the browser to the last look at a clip. **What the page hands over is checked like anything from outside:** the code runs in that same page, so `runner.ts` takes only the frames it asked for, by names of its own. On Linux the sandbox needs a browser that the system lets have one, such as Chrome from its own package. Titles, captions and slides never come through here: they keep `SAME_EVERY_TIME`, without the graphics card.

The page writes H.264 with WebCodecs, and FFmpeg only puts it into an MP4. A browser without that encoder hands over every picture, and FFmpeg encodes them. Each clip is looked at with ffprobe before it counts.

## How effects work

`engines/postfx` puts effects on a clip or a picture, from files to a file. `runner.ts` starts three programs at once: FFmpeg takes the frames of the range apart, `child.ts` draws on them, and FFmpeg puts them back between all the others. No frame is ever a file.

- **`steps.ts` turns a stack into small steps,** always the same ones for every frame. A node can have any name, so the pictures of nodes, those on the way there and ALM's own each begin in a way of their own. `kernels.ts` has each step twice, in WGSL and in plain numbers. `gpu.ts` runs the first with `vgpu` on Dawn, and `cpu.ts` the second, for a computer without a graphics card. Mesa's software driver counts as none, because ALM's own way is the same on every machine. To add an effect, write its kernel, its steps, and its node in the protocol. `test/postfx.test.ts` holds the two against each other.
- **`child.ts` gets as little as it can.** Node's `--permission` lets it read ALM's own files, Dawn and the job's folder. It can't write a file, start a program or a thread, and it sees none of anybody's keys. Node 24 has no such rule for the network, and Dawn is a program of its own that `--allow-addons` lets in. So `gpu.ts` names the file of Dawn itself, because `vgpu` would otherwise look for one on the internet. When the driver takes the process down, `runner.ts` starts again without the graphics card.
- **`track/` follows a logo,** without a model. `flow.ts` holds each frame against the one that was pinned, so nothing adds up over time. A frame that it gave up on is `isLost`, and so is one with a number that isn't one or without a way back. `isUsable()` says so for the runner and for whoever draws. `looks.ts` finds its light, its blur and what is in front of it. What it found lies in the worker's cache as JSON, one entry for each frame, with the points, the homography, the matte and how sure it is. Another tracker goes in with `addTracker()`, which takes only Apache-2.0 and MIT.
- **`matte.ts` puts a part of another clip over one** with FFmpeg alone, in YUV, so that what is outside of the matte goes to the encoder as it was.

Raise `FX_ENGINE` in `hash.ts` when the same stack comes out another way.

## How the check before the shoot works

`src/jobs/inspect.ts` looks through the stills of a film and changes nothing. `src/inspect/film.ts` says what is missing or behind, from what the library knows and by the page's own rules in `apps/web/src/production/chain.ts`. `pixels.ts` has FFmpeg make a gray copy of each still and looks for bars along its edges. A bar is dark along the whole edge and ends all at once, so a night scene has none. `vision.ts` asks a model on this machine, and only when the job names one. It has a `checkStays` of its own, takes the first installed model that can see, and turns whatever goes wrong there into one finding, so that nothing measured is lost.

## How sound works

Sound is mixed here in plain arithmetic with the player's gain and duck functions, then brought to the target loudness.

## Memes

`src/memes` runs inside the `crew` job. Three writers look at the same frames, each with an angle and a layout of its own, so no two options come out alike. Their prompts are in `agents/memes`. A still leaves as a PNG drawn once by the browser, with no video in between.

## Agents

Each part runs on a subscription that is signed in on this Mac, `claude`, `codex` or `agy`. Who writes and who edits is a setting, and can also be an API with a key and a cap, or a model on this machine. No API key is passed on to a program that the worker starts.

**ALM starts the Claude Code that you installed and signed in to yourself.** It never contains, shows or copies a Claude.ai sign-in, and never sees your account. The same goes for `codex`, `agy` and `higgsfield`. You are responsible for using each of them within its provider's terms.

- **Prompts** are plain Markdown in `agents/`. They are read for every run, so an edit counts at once.
- **Parts** are one line each in `src/agents/models.ts`. The models are in `providers/registry.json`, so one changed there changes for every part that uses it.
- `askFor({ model, role, prompt, shape })` answers with checked data and `askWords` with plain text. Both stream, time out, stop with the job and try once more when an answer is unusable. A used-up subscription or a missing sign-in is never retried. It becomes a plain sentence.
- An agent that needs tools gets a `Desk`: a local address that passes on ALM's own `/mcp`, for one project and one list of tools, and writes down every change.
- Read a project with `Snapshot.read`. `mayShow` says whether a file may go to a model.

What each tool can't switch off:

| Tool | Still there |
| --- | --- |
| `claude` | Nothing beyond ALM's tools. It lists its tools first, and the run stops if there is any other. |
| `codex` | Its patch tool, which the read-only sandbox refuses. With ALM's tools on, a JavaScript sandbox with no files, shell or network, because that is how it calls them. Questions and helper agents of its own. The director's global `~/.codex/AGENTS.md` is read too. |
| `agy` | `manage_task`, its own to-do list. For a drawing also `generate_image`, and nothing else. With ALM's tools on, `list_resources` and `read_resource`, which only reach ALM. |

`codex` runs as `codex app-server`, because `codex exec` shows nothing until its answer is complete.

## Older files

When the worker starts it asks for a new `derive` for each file that an older one couldn't finish: videos without `derived.sound`, SVG drawings and `.caf` sounds. The job ids come from the assets, so each is asked for once, and three times at most if it fails. **Deploy the API first**: an older one refuses the new field.
