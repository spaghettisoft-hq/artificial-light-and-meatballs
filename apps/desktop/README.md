# ALM for the desktop

The whole studio in one app: its server, its database, one window on it, and the parts of an app a web page cannot be. Only the worker is a program of its own, which the app starts and ends. Mac is the finished one. On Windows and Linux CI runs the tests and the package that the installers carry, and nobody has used the app there yet.

## How it works

| File in `src-tauri/src` | What it does |
| --- | --- |
| `studio.rs` | Starts `apps/api` in this process, gives the window its cookie, and opens the page. If the server can't start, the offline page says why. |
| `worker.rs`, `worker/` | Starts the worker once the server is up, starts it again after a crash, and holds on to all that it starts. |
| `place.rs` | The address of that server, what opens in the browser instead, and where `alm://` leads. |
| `home.rs` | The folder with the director's films. |
| `window.rs`, `memory.rs` | The window, and its place, zoom and color between launches. |
| `quit.rs` | Hides the window, and ends the worker, the server and the app once the page has seen the last key and written it. |
| `updates.rs` | Looks a second after launch, every 5 minutes, on coming back to the window, from the menu, and when the director changes the channel. |
| `downloads.rs` | Files land in Downloads under their own name and are shown in the file manager. |
| `os.rs` | What each system does its own way: questions, opening and showing files, one copy at a time, starting again. |
| `os/mac.rs` | The only `unsafe` code in a release. Takes Tauri's bridge out of the page, and moves the window. |
| `os/windows.rs`, `os/linux.rs`, `os/shared.rs` | Windows, Linux, and what those two do the same way. |
| `drive.rs` | Mac test builds only. Presses keys and clicks in the real app over a socket. |

**The films are in the system's folder for app data,** under `spaghettisoft/alm`: `~/Library/Application Support` on a Mac, `%LOCALAPPDATA%` on Windows and `~/.local/share` on Linux. `data` has `studio.db` with its `backups`, `port` and `session.json`, and `media` the files. A build with `--features drive` never uses that folder. It has one of its own, or the one that `ALM_DATA_DIR` names.

**The port stays the same for good.** The page keeps edits that are not saved yet in WebKit's storage, which belongs to the address with its port. The first start picks a free port and writes it to `data/port`. If another program has it later, the app asks: *Try again*, or *Open without the edits waiting on this computer*. It never takes another port by itself.

**The window has the director's key, and nobody else gets it.** It is a cookie that no script can read, new at each start, and the app sets it before the first page. *Open in Browser* makes a link that works once, for 30 seconds. Agents and the worker have another secret, in `data/session.json`. "Requests" in [the contract](../../docs/protocol.md#requests) has the rules.

**A damaged database is no reason to stay closed.** At each start the server looks it over, and comes back from its last whole backup by itself. The page then says what happened, and no money goes out until the director has seen it. Only when there is no backup to come back from does the offline page say so, and nothing is touched. "Coming back from a backup" in [the contract](../../docs/protocol.md#coming-back-from-a-backup) has the rest.

**Quitting takes the worker and the server along.** From the first moment no worker is started again. The page writes the last words first. Then the worker finishes, which takes up to two minutes in the middle of a paid job. After that, event streams and waiting workers end at once, other requests get a second, and the database goes back into its one file. A backup that isn't done is given up, and the next start makes one. An update does the same before it starts the new version.

**The worker brings its own Node.** Both lie in the app's resources, as `runtime/node` and `worker/main.js`, and the app looks for a Node nowhere else. On Linux the app itself is in `/usr/bin`, and the `node` there is somebody else's. For work on ALM, `ALM_WORKER_ENTRY` names another worker and `ALM_WORKER_NODE` another Node. A Mac gives an app that the Dock opens a `PATH` without Homebrew, npm or mise, so `worker/path.rs` adds the usual folders behind what is there. Otherwise the worker wouldn't find the director's `claude` or `codex`.

**The page cannot reach native code.** No permission is granted, and there are no commands to call. The test `the_page_may_call_nothing` keeps it so. On a Mac, Tauri's scripts and message channel are also removed before anything loads. Windows and Linux have only the first lock, so a Tauri plugin that puts a script in the page does not belong here. The app talks to the page, never the other way. It asks two things: how the page looks, and whether the spot under the pointer may move the window.

**The page may listen, and may not look.** ALM's own page in the main window gets the microphone when it asks, and macOS asks the director as well. The camera, everything else and the audience's window are refused. `entitlements.plist` holds that one permission. The film player sets `navigator.audioSession.type` to `playback`, and WebKit then refuses the microphone by itself, so a page sets `auto` before it listens.

**One page may open a window:** `/show/<project>`, the slides for a talk's audience. Every other new window goes to the browser.

**The page knows it is in the app** from ` ALMShell/<version> (mac|windows|linux)` in the user agent, which sets `data-shell` to that system. Only a Mac has no title bar. "The Mac app" in `apps/web/src/shell/shell.css` has the rest of the contract.

**No update feed is set.** `plugins.updater` in `tauri.conf.json` has no address and no key, so the app never looks for one. With a feed, updates are signed, and a name that isn't in the feed's own folder is refused. Only a release has one, from `tauri.release.conf.json`.

**The director chooses between Stable and Nightly in Settings, and the app asks its own server.** `updates.rs` waits for the server before it first looks, and hears of every change after that. The page takes no part in it. Without a server the app goes by Stable, so a release that repairs the studio still arrives. It asks the server again before it downloads an update and before it installs one, so a yes from before a change counts for nothing. Nightly has a feed of its own on the branch `feeds`, and both feeds only lead to signed files in the GitHub release of that version. No channel ever takes the app back to an older version, because that one may not be able to read the database.

**An update never interrupts.** The timer only changes the menu item. The question comes at launch or when the director returns to the window, never in full screen, and "Later" lasts until the next launch.

**Linux plays films with what the system has.** Without H.264 or AAC, the app says at launch which packages to install. A program that is not part of ALM starts through `os::program`, which undoes what an AppImage does to the environment.

## Links

- `alm://project/<id>/scene/<id>?t=<seconds>` opens that scene, `t` seconds into it. Without a scene, `t` counts from the start of the film.
- `alm://open/<path>` opens any page of ALM, such as `alm://open/library`.

macOS brings a link to the copy that runs. On Windows and Linux it starts a second one, which hands the link over and ends. `tauri.windows.conf.json` and `tauri.linux.conf.json` name the scheme there.

## Build

```sh
for part in apps/web apps/worker engines apps/desktop; do npm ci --prefix $part; done
npm --prefix apps/web run build
node apps/desktop/scripts/prepare-bundle.mjs
cd apps/desktop && npm run tauri build -- --config src-tauri/tauri.bundle.conf.json
```

| System | What it makes |
| --- | --- |
| Mac | The app and a `.dmg`, for the kind of Mac it is built on |
| Windows | An installer for one user, which gets WebView2 when it is missing |
| Linux | An AppImage and a `.deb`, which also open `alm://` links |

`prepare-bundle.mjs` fills `src-tauri/staged`: Node 24.18.1 from nodejs.org, checked against its SHA-256, and the worker with only the packages for this system. `--target win-x64` and the like do it for another one. It uses the `apps/web/dist` that is there, so build the web app again after a change.

**A plain `npm run tauri build`, the lints and the tests need nothing staged.** They only need `apps/web/dist`, and an app built that way has no worker.

The app is signed ad hoc, not by Apple, so macOS blocks a copy downloaded by a browser.

The file is `Artificial Light and Meatballs.app`. The app calls itself ALM in the menu bar.

The icons for Windows and Linux are made from the Mac's with `scripts/make-icons.mjs`.

## Check

```sh
mise run check-desktop                             # lints and unit tests
npm --prefix apps/web run build
node apps/desktop/scripts/verify.mjs --shots .run/shots   # the real app, about 10 minutes. Needs FFmpeg
```

`verify.mjs` builds two test copies the first time and keeps them in `.run/desktop-verify`. Delete that folder after changing the Rust code or the web app. It needs nothing else to run, and stays away from your own films.

```sh
node apps/desktop/scripts/prepare-bundle.mjs --use-local-node
node apps/desktop/scripts/smoke-package.mjs                # what the installers carry, under a minute once it is built
```

`smoke-package.mjs` runs the staged Node and worker beside the real server, in a folder with a space and an apostrophe in its name. The app's side is the real `supervisor.rs`, in a test that is otherwise ignored. It installs FFmpeg as Settings would, counts the frames of a film, and then stops the worker in the middle of one in four ways: a cancelled job, a normal quit, a killed worker and a killed app. Not one program may be left. `--resources` takes the `Contents/Resources` of a built app instead. CI runs it on all three systems, and doesn't build the installers.
