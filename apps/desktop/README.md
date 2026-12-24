# ALM for the desktop

One window on the studio, with the parts of an app a web page cannot be. Mac is the finished one. The code for Windows and Linux compiles, and nobody has run it yet. Web changes reach it without a release, because it loads the site.

## How it works

| File in `src-tauri/src` | What it does |
| --- | --- |
| `place.rs` | The one pinned address, what opens in the browser instead, and where `alm://` leads. |
| `studio.rs` | Opens the page at once, and swaps in the offline page only if `/api/health` stays silent. |
| `window.rs`, `memory.rs` | The window, and its place, zoom and color between launches. |
| `quit.rs` | Hides the window, and ends the app once the page has seen the last key and written it. |
| `updates.rs` | Looks a second after launch, every 5 minutes, on coming back to the window and from the menu. |
| `downloads.rs` | Files land in Downloads under their own name and are shown in the file manager. |
| `os.rs` | What each system does its own way: questions, opening and showing files, one copy at a time, starting again. |
| `os/mac.rs` | The only `unsafe` code in a release. Takes Tauri's bridge out of the page, and moves the window. |
| `os/windows.rs`, `os/linux.rs`, `os/shared.rs` | Windows, Linux, and what those two do the same way. |
| `drive.rs` | Mac test builds only. Presses keys and clicks in the real app over a socket. |

**The page cannot reach native code.** No permission is granted, and there are no commands to call. The test `the_page_may_call_nothing` keeps it so. On a Mac, Tauri's scripts and message channel are also removed before anything loads. Windows and Linux have only the first lock, so a Tauri plugin that puts a script in the page does not belong here. The app talks to the page, never the other way. It asks two things: how the page looks, and whether the spot under the pointer may move the window.

**The page may listen, and may not look.** ALM's own page in the main window gets the microphone when it asks, and macOS asks the director as well. The camera, everything else and the audience's window are refused. `entitlements.plist` holds that one permission. The film player sets `navigator.audioSession.type` to `playback`, and WebKit then refuses the microphone by itself, so a page sets `auto` before it listens.

**One page may open a window:** `/show/<project>`, the slides for a talk's audience. Every other new window goes to the browser.

**The page knows it is in the app** from ` ALMShell/<version> (mac|windows|linux)` in the user agent, which sets `data-shell` to that system. Only a Mac has no title bar. "The Mac app" in `apps/web/src/shell/shell.css` has the rest of the contract.

**No update feed is set.** `plugins.updater` in `tauri.conf.json` has no address and no key, so the app never looks for one. With a feed, updates are signed, and a name that isn't in the feed's own folder is refused.

**An update never interrupts.** The timer only changes the menu item. The question comes at launch or when the director returns to the window, never in full screen, and "Later" lasts until the next launch.

**Linux plays films with what the system has.** Without H.264 or AAC, the app says at launch which packages to install. A program that is not part of ALM starts through `os::program`, which undoes what an AppImage does to the environment.

## Links

- `alm://project/<id>/scene/<id>?t=<seconds>` opens that scene, `t` seconds into it. Without a scene, `t` counts from the start of the film.
- `alm://open/<path>` opens any page of ALM, such as `alm://open/library`.

macOS brings a link to the copy that runs. On Windows and Linux it starts a second one, which hands the link over and ends. `tauri.windows.conf.json` and `tauri.linux.conf.json` name the scheme there.

## Build

```sh
npm ci --prefix apps/web && npm ci --prefix apps/desktop
npm --prefix apps/desktop run tauri build
```

The app opens `http://127.0.0.1:4300`. Set `ALM_DESKTOP_ORIGIN` while building to pin a copy to another studio, which needs HTTPS unless it is on this machine. The app is signed ad hoc, not by Apple, so macOS blocks a copy downloaded by a browser.

The file is `Artificial Light and Meatballs.app`. The app calls itself ALM in the menu bar.

## Check

```sh
mise run check-desktop                             # lints and unit tests
npm --prefix apps/web run build
node apps/desktop/scripts/verify.mjs --shots .run/shots   # the real app, about 10 minutes
```

`verify.mjs` builds two test copies the first time and keeps them in `.run/desktop-verify`. Delete that folder after changing the Rust code.
