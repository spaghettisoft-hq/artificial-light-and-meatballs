# ALM web

What to reach for when you build a room. `docs/experience.md` is the bar and `DESIGN.md` owns the look.

| Folder | Use it for |
| --- | --- |
| `src/theme` | `tokens.css` has the palettes, type and spacing, and `alm.css` the studio's own. Color literals belong here or in `src/art`, and a test checks. |
| `src/motion` | `snap`, `glide` and `settle`, as `springs.*` for the `motion` library and `var(--glide)` in CSS. `useShared(id)` grows a card into the stage. `useSortable` is drag to reorder. |
| `src/ui` | Controls. `InlineText` for anything the director can type in. `data-tip="Name"` gives any element a tooltip. |
| `src/store` | Every read and write of ALM data. See below. |
| `src/shell` | `rooms.ts` lists what exists. `commands.ts` is the one registry behind keys, `?` and Cmd+K. `EditableText` is the field for anything the director writes. |
| `src/story` | What can happen to a script: split, join, paste, replace, timing, shots, history. Each is one `store.change`, and none of it knows about React. A new room, or the crew, calls these and does not write its own. |
| `src/onboarding` | The first run, at `/welcome`. `flow.ts` says what the next step is and goes back when the film lacks something, `starter.ts` makes the first film once whatever crashes, `edits.ts` is the first change with no model, and `writing.ts` asks for two more scenes, once in however many windows. `ConnectCard.tsx` connects anybody by what their entry in `providers/registry.json` needs, and names nobody. Only the place is kept, in the settings. |
| `src/script` | Script text on screen. Put `BeatRow` and `Field` inside a `ScriptSurface` and they get the same keys, menus, speakers and alternates everywhere. |
| `src/cards` | One scene at a time. So far: they draw on a picture, and what they draw and say share one clock and stay on this device until it is sent. |
| `src/board` | The wall, the outline, the shot list and one opened scene. It is the Rough Cut room. `BeforeScenes` is the wall before there is a script, and leads to it. `visual-mode.ts` is where another way to show a scene goes in, such as a 3D previs. `RunLine` says how far ALM is and what the one way on is. |
| `src/script/hold` | The screen in Script while they write, and its way onto the page. `model.ts` reads who sits there and what they wrote, and knows nothing about the drawing. `version.ts` finds where each line came from, and says nothing where it can't tell. `cutting.ts` is the script being cut into scenes: what stands where, and when. `ink.ts` draws, and only while something changes. |
| `src/memes` | One screen from a dropped clip to a file. `meme.ts` reads and writes a meme as a cut, for the room, the writers and the crew. |
| `src/artboard` | Words typed and moved on a picture, crash-safe, and Copy, Share and Download. `bench.css` is the layout for one large picture with others beside it. |
| `src/review` | The Review lens of Edit. `orders.ts` gets the notes they sent to the crew, even after a crash or a lost connection. `note-stage.ts` says where each note is. |
| `src/cut` | The Edit room. `CutRoom` has the lenses, `Cutting` is the three that change the cut. Only the lens on screen puts anything on the stage. `edit/` is everything a hand can do to a cut, as pure functions from one edit to the next. `desk.ts` plays an edit while it is made and saves it as one step. `strip/` is their hands on the strip, `family/` its other shapes and lengths, and `words/` its captions. |
| `src/publish` | The Publish room. It lays the versions, the framing and the export from `src/cut` out on a desk of its own. |
| `src/clearing` | The one question before a film goes out to everyone: who said yes, what is ours, and what comes from somebody else. `sort.ts` knows which is which. Publish and a workspace's page both ask it. |
| `src/images` | Posters, social cards, thumbnails and logos. `options.ts` makes five designs from what they have, `versions.ts` is every write, and `places.ts` is the geometry of dragging, snapping and new shapes. None of the three knows about React. |
| `src/film` | `buildFilm(entities)` turns a project into a film that plays now, and `filmFromCut` does the same for a saved cut. Pure, no DOM, and the render worker runs it too. |
| `src/presentations` | The Rehearse and Export rooms, and the audience's window at `/show/{project}`. `Talk` moves the one playhead. Both windows have one, and either can lead. |
| `src/voices` | Asks for scratch voices as the director writes, a few at a time from the line they are on. It never writes to a beat. The film finds each sound by its words, so undo needs no help. |
| `src/player` | `FilmPlayer`, the one player, with `Stage`, `Strip`, `SyncGrid`, `Compare` and the cards. See below. |
| `src/media` | Addresses of stored files, waveforms, filmstrips, one shared `speaker` for sound, and drag and drop between rooms. |
| `src/products` | The shelves on Projects, a product's page, and what an idea is for. `products.ts` says what a product is. |
| `src/library`, `src/cast`, `src/brands` | The library pages. Other rooms reuse `Picker` and `characterWords`. See below. |
| `src/writers` | The three pitches, the lines they keep, earlier rounds and what to borrow. It is Script with `view=pitches`. `start.ts` starts a run, from an idea to a drawn wall, and goes on with one. |
| `src/crew` | Asking for work and hearing back: the crew panel, other ways to say a line, and undoing a whole request. |
| `src/protocol` | Types and parsers for `docs/protocol.md`, IDs, ranks and credits. |

## Add a room

Add one entry to `rooms`, `pages`, `film` or `crew` in `src/shell/rooms.ts`. Until then nothing in the app points at it. The stage and strip stay mounted while rooms change beside them.

- `useSceneIds(projectId)` for the list and `useEntity("scene", id)` inside each card, so typing in one card renders one card.
- `<EditableText kind="beat" id={id} field="line" label="Line" />` saves as the director types, shows both texts when an edit collides, and marks a change by an agent.
- Nothing the director writes may disappear. A change the studio refuses is held with its words, `EditableText` shows the choice in place, and `LostWords` shows it when no field on screen does. While the caret is in a field, its entity stays on screen even if somebody deletes it.
- **Ask `store.agrees(id, field, shown)` before you cut or join the text of a field.** False means somebody changed it while they were in it. The field is asking them by then, so change nothing.
- `store.change("Split scene", (tx) => { tx.patch(...); tx.create(...) })` is one step, and Cmd+Z undoes it. It never waits.
- `useCommands([{ id, title, group, keys, run }])` adds keys while a component is on screen. `registerFinder` teaches Cmd+K a new kind of thing.
- `layout` is `beside`, `under`, `lead`, `alone` or `solo`, or a function of the spot. The board uses that to open a card onto the stage.
- `startWork(store, "crew", projectId, input)` in `src/crew/jobs.ts` asks the studio for any job, even offline, and `useWork(type, projectId)` follows it.
- `moveTo({ scene, f })` keeps the spot in the URL. Links are plain `<a href={projectHref(id, { scene })}>`.

## Use the library from another room

- `<Picker anchor={button} open={open} onClose={close} label="Choose a frame" kinds={["asset", "set"]} media="image" projectId={id} onPick={({ kind, ids }) => ...} />` chooses files, characters or sets. Anything in it can be dragged out, and new files can be pasted or dropped in.
- `useDropTarget(({ files, carried }) => ...)` makes any element take files, or things dragged from the library or the picker. Spread its `target`.
- **Anything that builds a prompt calls `characterWords` and `setWords`** from `src/cast/prompt.ts`. The dossier promises the director that those exact words are sent.
- `store.uploads.add(files, { projectId, silentOnly, goal })` puts a file on disk first, then sends it and survives a reload. `useIncoming()` is its progress. `losesSound(file, project)` is the rule for clips.
- `DraftText` is for one item in a list, such as a note. `EditableText` is for a field.
- A brand kit that a film uses is never edited. `openForEdit` in `src/brands/versions.ts` starts the next version instead.

`npm run demo -- <address>` fills a `mise run dev` stack with drawn frames, notes, takes, a cast, sets, sounds and a brand.

## Check it

- `npm run typecheck` keeps what it learned in `node_modules/.cache/tsc`, so a second run checks only the files that changed and those that depend on them, and `npm run build` after it costs about a second. It reports the same errors as a check without it. Delete that folder to start over; `npm ci` does too.
- `npm test` for the store and the shell.
- `npm run e2e` drives every way of losing words that was ever found, in Chromium and WebKit, against a throwaway stack. Add one when you find another.
- `npm run torture` is 200 random rounds in each: typing, closing the browser 0 to 50 ms after a key, no connection, two tabs, agents, deletes, undo and redo. A failure prints the seed. Run it after any change to `src/store`.

## Play a film

Never make a second player or rebuild a film in a room. `useProjectFilm(projectId)` gives every room the same one.

```tsx
const { player, setGap } = useProjectFilm(projectId);
const { film, status } = usePlayerState(player); // changes rarely
const frame = useFrame(player);                  // changes every frame, so keep it in a small component
player.seek(film.beats[3].at);
player.playFrom(frame);                          // from two seconds before
player.loop(spanOf(film, { sceneId }));
player.setScore("score-id");                     // under what is playing, with no gap
```

- `moveTo({ scene, beat })` puts the playhead on a line. While it plays, the URL follows the scene and the line, so `at.beat` is always the current one. It leaves the URL alone while the director types.
- Edit the store and the film follows, even while it plays. The playhead stays on the same moment of the same line.
- A room adds to the stage it does not own with `useOnStage(projectFilm, { over, dock, instead, marked, onMarker })`. `projectFilm.playInstead(film)` shows another version for a moment, and `lend()` hands the player to something like `Compare`.
- `spoken: true` on a room stops scratch voices being made while the director is in it.
- A room can put its own hands on the strip: `useOnStage(projectFilm, { tool })` with a `StripTool`. The strip keeps pointers, zoom and painting, and asks the tool what can be taken hold of. `src/cut/strip/hands.ts` is the example.
- `cuts: true` on a room in `rooms.ts` makes the stage play the `cut` in the address. Other rooms always play the live film.
- `targetAt` and `noteFrame` in `src/film` turn a frame into what a note points at, and back.
- Extra keys for a room go through `useCommands`. Playback already has its own.
- `npm run dev`, then `/player-lab.html`, plays every kind of film with made-up media. Run `npm run lab:media` first. It is not in the build.
- `npm run e2e:onboarding` opens a studio that nobody has ever used and goes through the first run in WebKit and Chromium. The first two steps have no worker, no model and no download. The rest has the real worker, which is killed in the middle, and a fake on this machine for everybody it could ask or pay. It needs FFmpeg, and CI runs it on Linux.
- `npm run e2e:memes` drops a clip and takes away the file in WebKit and Chromium, with the real worker and writers that follow a script.
- `npm run e2e:journey` makes a whole commercial, from one line to exported files, in about a minute for each browser. The writers follow a script and the provider is free. It counts steps as `docs/experience.md` does, prints them, and fails when a job takes more than its budget.
- `npm run e2e:production` shoots a small film in WebKit and Chromium, with the real worker and a provider that costs nothing.
- `npm run e2e:memo` talks to the idea box in WebKit and Chromium, with the real worker and listening model. The voice is a scratch one, and nothing records or is heard. It needs both voice models on this Mac.
- `npm run e2e:review` starts a studio of its own and goes through a whole review in WebKit and Chromium, with a crew that follows a script.
- `npm run e2e:cut` goes from a storyboard to finished files with the real worker, and compares them frame by frame. Set `ALM_E2E_URL` and `ALM_E2E_API` to use a stack that is already up.
- `npm run e2e:images` goes from an idea to a finished file in WebKit and Chromium, and compares the file with the screen. Stop your own dev server first, because Vite allows one for each folder.
- `npm run e2e:player` measures frames, cuts, sync and sound in WebKit and Chromium. Run it after touching `src/player`.
- Decode sound only through `BufferStore`. WebKit can freeze when it decodes sound while videos load, and several at once make it likely.

## Shoot a film

`src/production` is the Produce room, and `queue/` in it is the page in the rail.

- `Booking` holds what is chosen and the one way to pay. `shoot(ids)` prices them, uses an approval that still covers them, and otherwise opens the dialog. Nothing else may call the approval endpoints.
- `standingOf(store, shot)` says what is going on with a shot. The room, the strip and the stage all read it.
- `composePrompt` is what gets sent, and `PromptField` shows all of it. A new source of words goes in `addedWords`, so they see it too.
- `models/catalogue.json` comes from `node scripts/higgsfield-models.mjs`, which costs nothing. The good ones and their sentences are in `models.ts`. Prices are never written down. They come from a quote.
- A camera move they draw becomes the first and last picture of the clip, in `guide.ts`.
- `useOnStage(film, { instead, over, bands })` puts a room's parts on the stage and the strip. Call `film.lend()` while something else decides what plays.
- To see it work for nothing, use the fake provider in `apps/worker/README.md`.

## On a phone and a tablet

`src/shell/touch.css` is the last layer and holds what touch needs in every room. `src/shell/touch.ts` measures the keyboard.

- Mobile Safari spends the first tap on anything a hover would reveal. The build turns `:hover` off where nothing can hover, so write `:hover` as usual, and give a thumb another way to what it shows.
- `:root[data-keyboard]` is set while they type with the keyboard up, and `--keyboard` is its height. The app already ends above it. Do not measure it again.
- Something that fades out and comes back on a tap must rest at `opacity: 0.01`, or that tap does nothing else.
- On the strip a thumb scrubs from anywhere. Holding still lifts a pause, or whatever the room's tool offers.
- To keep the caret when a control is pressed, stop `mousedown`. Stopping `pointerdown` is not enough.
- `npm run e2e -- touch` checks sizes and menus at both sizes. It is not mobile Safari: use the iOS Simulator for the keyboard, the first tap and the notch.

## Design a picture

`src/player/cards/design.{ts,css}` is the one drawing of a poster. The room, its thumbnails and the renderer all use it, so a change there changes the file too.

- Sizes are in `cqmin` and layouts in container queries, so one design fits any shape.
- `fit.ts` sets letters as large as their box allows. It measures fractions of a pixel, because a thumbnail and a poster have to break their lines in the same place.
- `veil.ts` makes words read on any picture. It adds the least color it can, or turns the letters dark on a light picture. Never set a text color without it.
- A project only uses its own files and the studio's. `ownCopy` brings a picture over from another project, with its rights. For an image or a meme use `bringIn`, which also knows the scenes a picture was in.

## House rules

- Six text sizes (`--alm-text-*`), the spacing steps (`--alm-space-*`), and `.data` for timecode, cost and IDs.
- Media sits on `--alm-stage`, square, with nothing over it. Text goes beside the picture.
- Parse with `zod/mini`. Full `zod` adds 18 KB to first load.
- The controls use the browser's own `popover`, `<dialog>`, radio and range elements. UI SDK takes over in M3, as `docs/decisions.md` says. Until then it is not a dependency.
