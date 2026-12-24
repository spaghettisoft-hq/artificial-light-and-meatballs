# ALM for Mac

One window on the studio, with the parts of a Mac app a web page cannot be. Web changes reach it without a release, because it loads the site.

## How it works

| File in `src-tauri/src` | What it does |
| --- | --- |
| `place.rs` | The one pinned address, what opens in the browser instead, and where `alm://` leads. |
| `studio.rs` | Opens the page at once, and swaps in the offline page only if `/api/health` stays silent. |
| `window.rs`, `memory.rs` | The window, and its place, zoom and color between launches. |
| `quit.rs` | Hides the window, and ends the app once the page has seen the last key and written it. |
| `updates.rs` | Looks a second after launch, every 5 minutes, on coming back to the window and from the menu. |
| `downloads.rs` | Files land in Downloads under their own name and are shown in Finder. |
| `mac.rs` | The only `unsafe` code. Takes Tauri's bridge out of the page, and moves the window. |
| `drive.rs` | Test builds only. Presses keys and clicks in the real app over a socket. |

**The page cannot reach native code.** Tauri's scripts and message channel are removed before anything loads, no permission is granted, and there are no commands to call. The app talks to the page, never the other way. It asks two things: how the page looks, and whether the spot under the pointer may move the window.

**The page may listen, and may not look.** ALM's own page in the main window gets the microphone when it asks, and macOS asks the director as well. The camera, everything else and the audience's window are refused. `entitlements.plist` holds that one permission. The film player sets `navigator.audioSession.type` to `playback`, and WebKit then refuses the microphone by itself, so a page sets `auto` before it listens.

**One page may open a window:** `/show/<project>`, the slides for a talk's audience. Every other new window goes to the browser.

**The page knows it is in the app** from ` ALMShell/<version>` in the user agent, which sets `data-shell="mac"`. "The Mac app" in `apps/web/src/shell/shell.css` has the rest of the contract.

**No update feed is set.** `plugins.updater` in `tauri.conf.json` has no address and no key, so the app never looks for one. With a feed, updates are signed, and a name that isn't in the feed's own folder is refused.

**An update never interrupts.** The timer only changes the menu item. The question comes at launch or when the director returns to the window, never in full screen, and "Later" lasts until the next launch.

## Links

- `alm://project/<id>/scene/<id>?t=<seconds>` opens that scene, `t` seconds into it. Without a scene, `t` counts from the start of the film.
- `alm://open/<path>` opens any page of ALM, such as `alm://open/library`.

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
