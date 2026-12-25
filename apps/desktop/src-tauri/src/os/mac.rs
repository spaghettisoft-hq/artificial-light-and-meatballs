//! macOS: the few things only `AppKit` and `WebKit` can do.
//!
//! The one file with `unsafe` on a Mac. `objc2` marks a method unsafe when its author has not proved it
//! safe, so each use here says why it holds.
#![expect(
    unsafe_code,
    reason = "Tauri has no call for these, and Apple's frameworks need it"
)]

use std::cell::Cell;
use std::ffi::OsStr;
use std::path::{Path, PathBuf};
use std::process::{Command, Stdio};
use std::ptr::NonNull;

use block2::RcBlock;
use dispatch2::MainThreadBound;
use objc2::MainThreadMarker;
use objc2::rc::Retained;
use objc2_app_kit::{
    NSAlert, NSAlertFirstButtonReturn, NSApplication, NSApplicationActivationOptions, NSEvent,
    NSEventMask, NSModalResponse, NSRunningApplication, NSView, NSWindow, NSWindowStyleMask,
};
use objc2_foundation::{NSString, NSUserDefaults};
use objc2_web_kit::WKWebView;
use tauri::webview::WebviewWindowBuilder;
use tauri::{
    AppHandle, Builder, LogicalPosition, Manager, RunEvent, TitleBarStyle, WebviewWindow, Wry,
};

use super::Question;
use crate::memory::Memory;
use crate::{studio, window};

/// How the app names the system to the web app.
pub(crate) const NAME: &str = "mac";
/// What a message calls the machine.
pub(crate) const MACHINE: &str = "this Mac";
/// The kinds of file an update may be.
pub(crate) const UPDATES: &[&str] = &[".app.tar.gz"];
/// Puts the three buttons in the middle of ALM's 52 point top bar.
const LIGHTS: LogicalPosition<f64> = LogicalPosition::new(18.0, 28.0);
/// ALM's top bar, in the page's own pixels.
const TOP_BAR: f64 = 52.0;
/// Where the window's three buttons are, in points.
const BUTTONS: (f64, f64) = (80.0, 44.0);

/// A program to run in the background, such as the worker.
pub(crate) fn program(name: impl AsRef<OsStr>) -> Command {
    Command::new(name)
}

/// macOS keeps an app to one copy and brings it its links by itself.
pub(crate) fn plugins(builder: Builder<Wry>) -> Builder<Wry> {
    // The page's own process died. Everything typed is on disk, so it opens where it was.
    builder.on_web_content_process_terminate(|webview| drop(webview.reload()))
}

/// Takes an `alm://` link, and a click on the Dock.
#[expect(
    clippy::wildcard_enum_match_arm,
    reason = "Tauri adds events, and most are not for us"
)]
pub(crate) fn opened(app: &AppHandle, event: &RunEvent) {
    match event {
        RunEvent::Opened { urls } => {
            if let Some(link) = urls.first() {
                studio::open_link(app, link);
            }
        }
        RunEvent::Reopen { .. } => {
            if let Some(window) = window::main(app) {
                drop(window.show());
            }
        }
        _ => {}
    }
}

/// What Safari sends.
pub(crate) fn browser() -> String {
    "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15".to_owned()
}

/// The page runs to the top of the window, under its three buttons.
pub(crate) fn chrome(
    builder: WebviewWindowBuilder<'_, Wry, AppHandle>,
) -> WebviewWindowBuilder<'_, Wry, AppHandle> {
    builder
        .title_bar_style(TitleBarStyle::Overlay)
        .hidden_title(true)
        .traffic_light_position(LIGHTS)
}

/// Brings the copy that is already running to the front, if there is one.
pub(crate) fn focus_running_copy(identifier: &str) -> bool {
    let copies = NSRunningApplication::runningApplicationsWithBundleIdentifier(
        &NSString::from_str(identifier),
    );
    let own = i32::try_from(std::process::id()).unwrap_or_default();
    // For a moment after a copy quits, macOS still lists it. After an update that is the old one,
    // and giving way to it would leave no copy at all.
    let alive = |copy: &NSRunningApplication| {
        let pid = copy.processIdentifier();
        pid != own
            && Command::new("/bin/kill")
                .args(["-0", &pid.to_string()])
                .output()
                .is_ok_and(|asked| asked.status.success())
    };
    let Some(other) = copies.iter().find(|copy| alive(copy)) else {
        return false;
    };
    other.activateWithOptions(NSApplicationActivationOptions::ActivateAllWindows);
    true
}

/// The window and the page in it, as macOS has them.
pub(crate) fn page(
    shell: &WebviewWindow,
    mtm: MainThreadMarker,
) -> Option<(Retained<NSWindow>, Retained<WKWebView>)> {
    let wanted = shell.ns_window().ok()?.cast::<NSWindow>().cast_const();
    let window = NSApplication::sharedApplication(mtm)
        .windows()
        .iter()
        .find(|window| std::ptr::eq(Retained::as_ptr(window), wanted))?;
    let page = web_view_in(&*window.contentView()?)?;
    Some((window, page))
}

fn web_view_in(view: &NSView) -> Option<Retained<WKWebView>> {
    view.subviews()
        .iter()
        .find_map(|child| match child.downcast::<WKWebView>() {
            Ok(page) => Some(page),
            Err(other) => web_view_in(&other),
        })
}

/// Takes Tauri out of the page: its scripts, with the key its calls need, and the channel they
/// use. The app grants no permission to call anything either, so this is the first lock of two.
pub(crate) fn strip_bridge(shell: &WebviewWindow) -> Result<(), &'static str> {
    let mtm = MainThreadMarker::new().ok_or("not on the main thread")?;
    let (_, page) = page(shell, mtm).ok_or("the window has no page")?;
    // SAFETY: plain calls on live objects, on the main thread, as WebKit asks. Removing a handler
    // that is not there does nothing.
    unsafe {
        let content = page.configuration().userContentController();
        content.removeAllUserScripts();
        content.removeScriptMessageHandlerForName(&NSString::from_str("ipc"));
    }
    Ok(())
}

/// Lets the window move by the empty parts of ALM's top bar. The page has no say in it: the app
/// asks what is under the pointer. It asks after the press, so a slow page delays nothing.
pub(crate) fn let_top_bar_drag(app: &AppHandle) -> Result<(), &'static str> {
    let app = app.clone();
    let pressed = RcBlock::new(move |event: NonNull<NSEvent>| {
        // SAFETY: AppKit passes an event that lives for the length of this call.
        let press = unsafe { event.as_ref() };
        if let Some(mtm) = MainThreadMarker::new() {
            press_on_top_bar(&app, press, mtm);
        }
        event.as_ptr()
    });
    // SAFETY: the block returns the event it was given, which is a valid pointer.
    let monitor = unsafe {
        NSEvent::addLocalMonitorForEventsMatchingMask_handler(NSEventMask::LeftMouseDown, &pressed)
    };
    // It listens for as long as the app runs, so nothing keeps the way to remove it.
    monitor.map(drop).ok_or("macOS refused to report presses")
}

fn press_on_top_bar(app: &AppHandle, press: &NSEvent, mtm: MainThreadMarker) {
    let Some(shell) = window::main(app) else {
        return;
    };
    let Some((window, _)) = page(&shell, mtm) else {
        return;
    };
    if press.windowNumber() != window.windowNumber()
        || window.styleMask().contains(NSWindowStyleMask::FullScreen)
    {
        return;
    }
    let at = press.locationInWindow();
    let (x, y) = (at.x, window.frame().size.height - at.y);
    let zoom = app.state::<Memory>().kept().zoom;
    if y > TOP_BAR * zoom || (x < BUTTONS.0 && y < BUTTONS.1) {
        return;
    }
    let question = format!(
        "getComputedStyle(document.elementFromPoint({}, {}) ?? document.body).getPropertyValue('--shell-drag').trim()",
        x / zoom,
        y / zoom
    );
    // SAFETY: an event is not changed after AppKit makes it, and this only keeps it alive.
    let Some(press) = (unsafe { Retained::retain(std::ptr::from_ref(press).cast_mut()) }) else {
        return;
    };
    let press = MainThreadBound::new(press, mtm);
    let app = app.clone();
    drop(shell.eval_with_callback(question, move |answer| {
        if answer != "\"move\"" {
            return;
        }
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let press = press.get(mtm);
        if press.clickCount() == 2 {
            if let Some(window) = window_of(&app, mtm) {
                double_click(&window);
            }
        } else if NSEvent::pressedMouseButtons() & 1 == 1
            && let Some(window) = window_of(&app, mtm)
        {
            window.performWindowDragWithEvent(press);
        }
    }));
}

fn window_of(app: &AppHandle, mtm: MainThreadMarker) -> Option<Retained<NSWindow>> {
    page(&window::main(app)?, mtm).map(|(window, _)| window)
}

/// Does what System Settings says a double click on a title bar does.
fn double_click(window: &NSWindow) {
    let chosen = NSUserDefaults::standardUserDefaults()
        .stringForKey(&NSString::from_str("AppleActionOnDoubleClick"))
        .map(|action| action.to_string());
    match chosen.as_deref() {
        Some("None") => {}
        Some("Minimize") => window.performMiniaturize(None),
        _ => window.performZoom(None),
    }
}

/// Asks on the window, and gives `answered` the number of the button.
pub(crate) fn ask(
    app: &AppHandle,
    question: Question,
    answered: impl FnOnce(usize) + Send + 'static,
) {
    let owner = app.clone();
    drop(app.run_on_main_thread(move || {
        let Some(mtm) = MainThreadMarker::new() else {
            return;
        };
        let Some(window) = window_of(&owner, mtm) else {
            return;
        };
        let alert = NSAlert::new(mtm);
        alert.setMessageText(&NSString::from_str(&question.title));
        alert.setInformativeText(&NSString::from_str(&question.detail));
        for title in &question.buttons {
            let button = alert.addButtonWithTitle(&NSString::from_str(title));
            if !question.return_answers {
                button.setKeyEquivalent(&NSString::new());
            }
        }
        let answered = Cell::new(Some(answered));
        let done = RcBlock::new(move |response: NSModalResponse| {
            if let (Some(answered), Ok(button)) = (
                answered.take(),
                usize::try_from(response - NSAlertFirstButtonReturn),
            ) {
                answered(button);
            }
        });
        alert.beginSheetModalForWindow_completionHandler(&window, Some(&done));
    }));
}

/// Opens an address in the app macOS picks for it.
pub(crate) fn open(address: &str) {
    run_open(&[OsStr::new(address)]);
}

/// Shows a file in Finder.
pub(crate) fn reveal(file: &Path) {
    run_open(&[OsStr::new("-R"), file.as_os_str()]);
}

fn run_open(arguments: &[&OsStr]) {
    if let Ok(mut child) = Command::new("/usr/bin/open").args(arguments).spawn() {
        drop(tauri::async_runtime::spawn_blocking(move || {
            drop(child.wait());
        }));
    }
}

/// Opens this app again once it is gone. `open` run by the app itself would only bring this copy
/// forward.
pub(crate) fn reopen(_app: &AppHandle) -> Option<Command> {
    // For a moment after it is gone, macOS still answers that it is closing. Hence the tries.
    let script = r#"while kill -0 "$0" 2>/dev/null; do sleep 0.05; done
        for _ in $(seq 100); do /usr/bin/open "$1" 2>/dev/null && exit; sleep 0.1; done"#;
    let mut command = Command::new("/bin/sh");
    command
        .args(["-c", script, &std::process::id().to_string()])
        .arg(bundle()?)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    Some(command)
}

/// `/Applications/Artificial Light and Meatballs.app`
fn bundle() -> Option<PathBuf> {
    let program = std::env::current_exe().ok()?;
    program
        .ancestors()
        .nth(3)
        .filter(|path| path.extension().is_some_and(|kind| kind == "app"))
        .map(Path::to_owned)
}
