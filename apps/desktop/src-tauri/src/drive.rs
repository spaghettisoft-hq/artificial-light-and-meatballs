//! Lets a test press keys, click and look, in the real app, on a Mac nobody is sitting at.
//! Only a build with `--features drive` has it. A release never passes that.
//!
//! One JSON request per line on `drive.sock` in the app's config folder, one JSON answer each.
//! Keys and clicks are real events, so they take the same path as the director's.
#![expect(unsafe_code, reason = "AppKit and WebKit have no safe call for these")]

use std::io::{BufRead, BufReader, Write};
use std::os::unix::net::{UnixListener, UnixStream};
use std::sync::mpsc;
use std::time::Duration;

use objc2::rc::Retained;
use objc2::runtime::{AnyObject, NSObject, ProtocolObject};
use objc2::{DefinedClass, MainThreadMarker, MainThreadOnly, define_class, sel};
use objc2_app_kit::{
    NSApplication, NSBitmapImageFileType, NSBitmapImageRep, NSButton, NSDragOperation,
    NSDraggingDestination, NSDraggingFormation, NSDraggingInfo, NSEvent, NSEventModifierFlags,
    NSEventType, NSPasteboard, NSTextField, NSView, NSWindow, NSWindowButton,
};
use objc2_foundation::{
    NSArray, NSDictionary, NSObjectProtocol, NSPoint, NSProcessInfo, NSRect, NSSize, NSString,
    NSURL,
};
use objc2_web_kit::WKWebView;
use serde::Deserialize;
use serde_json::{Value, json};
use tauri::{AppHandle, Manager};

use crate::studio::Studio;
use crate::{menu, os, window};

#[derive(Debug, Deserialize)]
#[serde(rename_all = "snake_case")]
enum Ask {
    Js(String),
    Type(String),
    /// Command and a letter.
    Cmd(String),
    /// Points from the top left of the window, and how many clicks.
    Click(f64, f64, isize),
    Menu(String),
    /// What the Edit menu's standard items send, since an app behind a lock has no key window.
    Edit(String),
    /// Brings this file in, moves it or drops it at a point. In that order, a moment apart.
    Drag(String, String, f64, f64),
    /// Presses this button on the sheet.
    Answer(usize),
    Frame(f64, f64, f64, f64),
    Full(bool),
    Shot(String),
    /// A link that lets the test in as the director, at this path.
    Ticket(String),
    State,
}

pub(crate) fn listen(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    keep_painting(app);
    pretend_microphone(app);
    let folder = app.path().app_config_dir()?;
    std::fs::create_dir_all(&folder)?;
    let path = folder.join("drive.sock");
    drop(std::fs::remove_file(&path));
    let listener = UnixListener::bind(path)?;
    let app = app.clone();
    drop(std::thread::spawn(move || {
        for client in listener.incoming().flatten() {
            let app = app.clone();
            drop(std::thread::spawn(move || drop(serve(&app, &client))));
        }
    }));
    Ok(())
}

/// `WebKit`'s pretend microphone, which plays a tone to the page and asks macOS for nothing. No test
/// ever listens to a room.
fn pretend_microphone(app: &AppHandle) {
    let page = MainThreadMarker::new().and_then(|mtm| os::page(&window::main(app)?, mtm));
    if let Some((_, page)) = page {
        // SAFETY: a private setter that takes one flag. Only a test build has this file.
        unsafe {
            let preferences = page.configuration().preferences();
            let (): () = objc2::msg_send![&preferences, _setMockCaptureDevicesEnabled: true];
        }
    }
}

/// A page stops painting while its window is covered, and on a locked Mac every window is.
fn keep_painting(app: &AppHandle) {
    let page = MainThreadMarker::new().and_then(|mtm| os::page(&window::main(app)?, mtm));
    if let Some((_, page)) = page {
        // SAFETY: a private setter that takes one flag. Only a test build has this file.
        let (): () = unsafe { objc2::msg_send![&page, _setWindowOcclusionDetectionEnabled: false] };
    }
}

fn serve(app: &AppHandle, client: &UnixStream) -> std::io::Result<()> {
    let mut out = client;
    for line in BufReader::new(client).lines() {
        let answer = match serde_json::from_str(&line?) {
            Ok(ask) => answer(app, ask),
            Err(error) => json!({ "error": error.to_string() }),
        };
        writeln!(out, "{answer}")?;
    }
    Ok(())
}

fn answer(app: &AppHandle, ask: Ask) -> Value {
    let (reply, answer) = mpsc::channel::<Value>();
    let owner = app.clone();
    let asked = if let Ask::Js(script) = ask {
        window::main(app).map(|window| {
            window.eval_with_callback(script, move |answer| {
                drop(reply.send(serde_json::from_str(&answer).unwrap_or(Value::Null)));
            })
        })
    } else {
        Some(app.run_on_main_thread(move || {
            let done = MainThreadMarker::new().and_then(|mtm| act(&owner, ask, mtm));
            drop(reply.send(done.unwrap_or(Value::Null)));
        }))
    };
    match asked {
        Some(Ok(())) => answer
            .recv_timeout(Duration::from_secs(10))
            .unwrap_or_else(|_| json!({ "error": "no answer" })),
        _ => json!({ "error": "the app is closing" }),
    }
}

fn act(app: &AppHandle, ask: Ask, mtm: MainThreadMarker) -> Option<Value> {
    let (window, page) = os::page(&window::main(app)?, mtm)?;
    match ask {
        Ask::Js(_) => return None,
        Ask::Type(text) => {
            for letter in text.chars() {
                press(&window, &letter.to_string(), false, mtm)?;
            }
        }
        Ask::Cmd(key) => press(&window, &key, true, mtm)?,
        Ask::Click(x, y, times) => click(&window, &page, (x, y), times)?,
        Ask::Menu(id) => menu::run(app, &id),
        Ask::Edit(what) => {
            let action = match what.as_str() {
                "copy" => sel!(copy:),
                "paste" => sel!(paste:),
                "select" => sel!(selectAll:),
                _ => return None,
            };
            // SAFETY: each of these takes the sender, which may be nothing.
            let sent = unsafe {
                NSApplication::sharedApplication(mtm).sendAction_to_from(action, Some(&page), None)
            };
            return Some(json!(sent));
        }
        Ask::Drag(stage, path, x, y) => {
            let at = NSPoint::new(x, window.frame().size.height - y);
            let file = NSURL::fileURLWithPath(&NSString::from_str(&path));
            let drag = FileDrag::new(&window, at, &file, mtm);
            let info: &ProtocolObject<dyn NSDraggingInfo> = ProtocolObject::from_ref(&*drag);
            let act = || match stage.as_str() {
                "enter" => page.draggingEntered(info) == NSDragOperation::Copy,
                "move" => page.draggingUpdated(info) == NSDragOperation::Copy,
                _ => page.prepareForDragOperation(info) && page.performDragOperation(info),
            };
            return Some(
                match objc2::exception::catch(std::panic::AssertUnwindSafe(act)) {
                    Ok(taken) => json!(taken),
                    Err(thrown) => json!({ "error": format!("{thrown:?}") }),
                },
            );
        }
        Ask::Answer(number) => {
            let sheet = window.attachedSheet()?;
            let button = all::<NSButton>(&*sheet.contentView()?)
                .into_iter()
                .nth(number)?;
            // SAFETY: a click with no sender is what a key press sends.
            unsafe { button.performClick(None) };
        }
        Ask::Frame(x, y, width, height) => {
            let shell = window::main(app)?;
            shell.set_position(tauri::LogicalPosition::new(x, y)).ok()?;
            shell
                .set_size(tauri::LogicalSize::new(width, height))
                .ok()?;
        }
        Ask::Full(on) => window::main(app)?.set_fullscreen(on).ok()?,
        Ask::Shot(path) => return Some(json!(shoot(&window, &path)?)),
        Ask::Ticket(path) => return Some(json!(app.state::<Studio>().ticket(&path)?)),
        Ask::State => return state(app, &window, mtm),
    }
    Some(json!(true))
}

fn state(app: &AppHandle, window: &NSWindow, mtm: MainThreadMarker) -> Option<Value> {
    let shell = window::main(app)?;
    let sheet = window
        .attachedSheet()
        .and_then(|sheet| sheet.contentView())
        .map(|content| {
            let text: Vec<_> = all::<NSTextField>(&content)
                .iter()
                .map(|field| field.stringValue().to_string())
                .collect();
            let buttons: Vec<_> = all::<NSButton>(&content)
                .iter()
                .map(|button| button.title().to_string())
                .collect();
            json!({ "text": text, "buttons": buttons })
        });
    let at = window.frame();
    let lights: Vec<_> = [
        NSWindowButton::CloseButton,
        NSWindowButton::MiniaturizeButton,
        NSWindowButton::ZoomButton,
    ]
    .into_iter()
    .filter_map(|kind| window.standardWindowButton(kind))
    .map(|button| {
        let place = button.convertRect_toView(button.bounds(), None);
        let top = at.size.height - place.origin.y - place.size.height;
        [place.origin.x, top, place.size.width, place.size.height]
    })
    .collect();
    Some(json!({
        // There is none before the first page.
        "url": shell.url().ok().map(String::from),
        "title": window.title().to_string(),
        "version": app.package_info().version.to_string(),
        "full": shell.is_fullscreen().ok()?,
        "frame": [at.origin.x, at.origin.y, at.size.width, at.size.height],
        "visible": window.isVisible(),
        "active": NSApplication::sharedApplication(mtm).isActive(),
        "sheet": sheet,
        "lights": lights,
    }))
}

fn all<T: objc2::DowncastTarget>(view: &NSView) -> Vec<Retained<T>> {
    let mut found = Vec::new();
    for child in &view.subviews() {
        match child.downcast::<T>() {
            Ok(wanted) => found.push(wanted),
            Err(other) => found.extend(all::<T>(&other)),
        }
    }
    found
}

/// The key code of a letter on a US keyboard.
fn code(key: &str) -> u16 {
    // In the order of their codes. A dot is a key this does not press.
    const KEYS: &str = "asdfhgzxcv.bqweryt123465=97-80.ou.ip\rlj.k....nm.. ...\u{1b}";
    let small = key.to_lowercase();
    KEYS.chars()
        .position(|each| each != '.' && small.starts_with(each))
        .and_then(|at| u16::try_from(at).ok())
        .unwrap_or_default()
}

fn press(window: &NSWindow, key: &str, cmd: bool, mtm: MainThreadMarker) -> Option<()> {
    let mut flags = NSEventModifierFlags::empty();
    flags.set(NSEventModifierFlags::Command, cmd);
    flags.set(
        NSEventModifierFlags::Shift,
        key.chars().any(char::is_uppercase),
    );
    let text = NSString::from_str(key);
    for kind in [NSEventType::KeyDown, NSEventType::KeyUp] {
        let event = NSEvent::keyEventWithType_location_modifierFlags_timestamp_windowNumber_context_characters_charactersIgnoringModifiers_isARepeat_keyCode(
            kind, NSPoint::ZERO, flags, now(), window.windowNumber(), None, &text, &text, false, code(key),
        )?;
        NSApplication::sharedApplication(mtm).postEvent_atStart(&event, false);
    }
    Some(())
}

/// One click goes straight to the page, because the first click on an app in the background only
/// brings it forward. Two go through the app, which looks for them on the top bar.
fn click(window: &NSWindow, page: &WKWebView, at: (f64, f64), times: isize) -> Option<()> {
    let place = NSPoint::new(at.0, window.frame().size.height - at.1);
    for kind in [NSEventType::LeftMouseDown, NSEventType::LeftMouseUp] {
        let event = NSEvent::mouseEventWithType_location_modifierFlags_timestamp_windowNumber_context_eventNumber_clickCount_pressure(
            kind, place, NSEventModifierFlags::empty(), now(), window.windowNumber(), None, 0, times, 1.0,
        )?;
        if times > 1 {
            NSApplication::sharedApplication(MainThreadMarker::from(window))
                .postEvent_atStart(&event, false);
        } else if kind == NSEventType::LeftMouseDown {
            page.mouseDown(&event);
        } else {
            page.mouseUp(&event);
        }
    }
    Some(())
}

struct FileDragIvars {
    window: Retained<NSWindow>,
    at: NSPoint,
    board: Retained<NSPasteboard>,
}

define_class!(
    // SAFETY: NSObject asks nothing of its subclasses, and this has no Drop.
    #[unsafe(super(NSObject))]
    #[thread_kind = MainThreadOnly]
    #[ivars = FileDragIvars]
    struct FileDrag;

    unsafe impl NSObjectProtocol for FileDrag {}

    /// The parts of a drag that `WebKit` asks for.
    unsafe impl NSDraggingInfo for FileDrag {
        #[unsafe(method_id(draggingDestinationWindow))]
        fn destination(&self) -> Option<Retained<NSWindow>> {
            Some(self.ivars().window.clone())
        }

        #[unsafe(method(draggingSourceOperationMask))]
        fn operations(&self) -> NSDragOperation {
            NSDragOperation::Copy
        }

        #[unsafe(method(draggingLocation))]
        fn location(&self) -> NSPoint {
            self.ivars().at
        }

        #[unsafe(method_id(draggingPasteboard))]
        fn board(&self) -> Retained<NSPasteboard> {
            self.ivars().board.clone()
        }

        #[unsafe(method_id(draggingSource))]
        fn source(&self) -> Option<Retained<AnyObject>> {
            None
        }

        #[unsafe(method(draggingSequenceNumber))]
        fn sequence(&self) -> isize {
            1
        }

        #[unsafe(method(numberOfValidItemsForDrop))]
        fn items(&self) -> isize {
            1
        }

        #[unsafe(method(setNumberOfValidItemsForDrop:))]
        fn set_items(&self, _count: isize) {}

        #[unsafe(method(draggingFormation))]
        fn formation(&self) -> NSDraggingFormation {
            NSDraggingFormation::Default
        }

        #[unsafe(method(setDraggingFormation:))]
        fn set_formation(&self, _formation: NSDraggingFormation) {}

        #[unsafe(method(animatesToDestination))]
        fn animates(&self) -> bool {
            false
        }

        #[unsafe(method(setAnimatesToDestination:))]
        fn set_animates(&self, _animates: bool) {}

        #[unsafe(method(enumerateDraggingItemsWithOptions:forView:classes:searchOptions:usingBlock:))]
        fn each_item(
            &self,
            _options: usize,
            _view: Option<&NSView>,
            _classes: &NSArray,
            _search: &NSDictionary,
            _block: *mut AnyObject,
        ) {
        }
    }
);

impl FileDrag {
    fn new(
        window: &Retained<NSWindow>,
        at: NSPoint,
        file: &NSURL,
        mtm: MainThreadMarker,
    ) -> Retained<Self> {
        let board = NSPasteboard::pasteboardWithUniqueName();
        board.clearContents();
        let files = NSArray::from_slice(&[ProtocolObject::from_ref(file)]);
        board.writeObjects(&files);
        let ivars = FileDragIvars {
            window: window.clone(),
            at,
            board,
        };
        // SAFETY: NSObject's init takes nothing and returns the object.
        unsafe { objc2::msg_send![super(Self::alloc(mtm).set_ivars(ivars)), init] }
    }
}

/// `WebKit` counts how fresh a press is from the time on it.
fn now() -> f64 {
    NSProcessInfo::processInfo().systemUptime()
}

/// A picture of this window alone, which needs no permission.
fn shoot(window: &NSWindow, path: &str) -> Option<usize> {
    use objc2_core_graphics::{CGWindowImageOption, CGWindowListOption};
    let number = u32::try_from(window.windowNumber()).ok()?;
    let its_own = NSRect::new(NSPoint::new(f64::INFINITY, f64::INFINITY), NSSize::ZERO);
    #[expect(deprecated, reason = "its replacement asks a person for permission")]
    let image = objc2_core_graphics::CGWindowListCreateImage(
        its_own,
        CGWindowListOption::OptionIncludingWindow,
        number,
        CGWindowImageOption::BoundsIgnoreFraming,
    )?;
    let bitmap =
        NSBitmapImageRep::initWithCGImage(<NSBitmapImageRep as objc2::AnyThread>::alloc(), &image);
    // SAFETY: an empty dictionary holds no value of a wrong type.
    let png = unsafe {
        bitmap.representationUsingType_properties(NSBitmapImageFileType::PNG, &NSDictionary::new())
    }?;
    std::fs::write(path, png.to_vec()).ok()?;
    Some(png.len())
}
