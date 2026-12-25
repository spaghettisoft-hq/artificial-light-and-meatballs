//! The window: how it opens, what it remembers, and what the page inside may do.

use std::sync::atomic::{AtomicU32, Ordering};
use std::time::Duration;

use tauri::utils::config::Color;
use tauri::webview::{
    NewWindowFeatures, NewWindowResponse, PageLoadEvent, PermissionKind, PermissionResponse,
    WebviewWindowBuilder,
};
use tauri::{AppHandle, Manager, Theme, Url, WebviewUrl, WebviewWindow, Window, WindowEvent};

use crate::downloads;
use crate::memory::{self, Frame, Memory};
use crate::os;
use crate::place::{self, Goes, Site};
use crate::quit;
use crate::studio::{self, Studio};
use crate::updates;

pub(crate) const MAIN: &str = "main";

const SIZE: (f64, f64) = (1440.0, 900.0);
const LEAST: (f64, f64) = (760.0, 520.0);
const ZOOMS: [f64; 9] = [0.5, 0.67, 0.8, 0.9, 1.0, 1.1, 1.25, 1.5, 2.0];

/// Asks the page how it looks now.
pub(crate) const LOOK: &str = r#"(() => {
  const root = document.documentElement;
  return [root.dataset.theme ?? "", ...(getComputedStyle(root).backgroundColor.match(/\d+/g) ?? []).slice(0, 3)].join();
})()"#;

pub(crate) fn main(app: &AppHandle) -> Option<WebviewWindow> {
    app.get_webview_window(MAIN)
}

/// Opens the window in its old place, in the page's color, with nothing in it yet.
pub(crate) fn open(app: &AppHandle) -> Result<(), Box<dyn std::error::Error>> {
    let memory = Memory::read(&app.path().app_config_dir()?);
    let kept = memory.kept().clone();
    app.manage(memory);

    let screens: Vec<Frame> = app.available_monitors()?.iter().map(screen).collect();
    let [red, green, blue] = kept.canvas;
    let dark = u16::from(red) + u16::from(green) + u16::from(blue) < 384;
    let builder = WebviewWindowBuilder::new(app, MAIN, WebviewUrl::External(Url::parse("about:blank")?))
        // It stays this. macOS puts the buttons back where they were when a title changes.
        .title("Artificial Light and Meatballs")
        .min_inner_size(LEAST.0, LEAST.1)
        .background_color(Color(red, green, blue, 255))
        .theme(Some(if dark { Theme::Dark } else { Theme::Light }))
        .accept_first_mouse(false)
        // The page gets dropped files itself, the way a browser gives them.
        .disable_drag_drop_handler()
        .user_agent(&user_agent(app))
        .on_navigation(navigates(app.clone()))
        .on_new_window(opens_window(app.clone()))
        .on_permission_request(|webview, kind| {
            let app = webview.app_handle();
            may_use(app.state::<Studio>().site().as_ref(), webview.url().ok().as_ref(), kind)
        })
        .on_download(downloads::handle)
        .on_page_load(|window, load| {
            let app = window.app_handle();
            match load.event() {
                PageLoadEvent::Started => dress(app),
                PageLoadEvent::Finished => {
                    studio::loaded(app, load.url());
                    #[cfg(target_os = "linux")]
                    os::check_codecs(app);
                }
            }
        });
    let builder = os::chrome(builder);
    let place = kept.frame.and_then(|old| memory::fit(old, &screens));
    let builder = if let Some(at) = place {
        builder.position(at.x, at.y).inner_size(at.width, at.height)
    } else {
        let room = screens
            .first()
            .map_or(SIZE, |first| (first.width, first.height - 80.0));
        builder
            .inner_size(SIZE.0.min(room.0), SIZE.1.min(room.1))
            .center()
    };
    let window = builder.build()?;
    // Nothing from the network has loaded yet, and nothing will if this fails.
    os::strip_bridge(&window)?;
    #[cfg(target_os = "macos")]
    os::let_top_bar_drag(app)?;
    window.set_zoom(kept.zoom)?;
    // Not while it is made, or leaving full screen would not find the old size.
    window.set_fullscreen(kept.full_screen)?;
    Ok(())
}

/// What the system's own browser sends, and two words more so the web app knows where it is.
fn user_agent(app: &AppHandle) -> String {
    let version = &app.package_info().version;
    format!("{} ALMShell/{version} ({})", os::browser(), os::NAME)
}

fn navigates(app: AppHandle) -> impl Fn(&Url) -> bool {
    move |url| match place::decide(app.state::<Studio>().site().as_ref(), url) {
        Goes::Here => true,
        Goes::Browser => {
            os::open(url.as_str());
            false
        }
        Goes::Nowhere => false,
    }
}

/// ALM's own page may listen, so that the director can tell it an idea. Nothing may look. macOS asks him
/// too, the first time.
fn may_use(site: Option<&Site>, page: Option<&Url>, kind: PermissionKind) -> PermissionResponse {
    let ours = site.zip(page).is_some_and(|(site, page)| site.owns(page));
    if matches!(kind, PermissionKind::Microphone) && ours {
        PermissionResponse::Allow
    } else {
        PermissionResponse::Deny
    }
}

/// ALM is one window, and one more for the audience of a talk. Anything else that asks for a
/// window gets the browser.
fn opens_window(
    app: AppHandle,
) -> impl Fn(Url, NewWindowFeatures) -> NewWindowResponse<tauri::Wry> {
    move |url, features| {
        let site = app.state::<Studio>().site();
        let ours = site.as_ref().is_some_and(|site| site.owns(&url));
        if ours && url.path().starts_with("/show/") {
            return match audience(&app, features) {
                Ok(window) => NewWindowResponse::Create { window },
                Err(_) => NewWindowResponse::Deny,
            };
        }
        if ours {
            studio::open_path_in_browser(&app, &place::path_of(&url));
        } else if place::decide(site.as_ref(), &url) == Goes::Browser {
            os::open(url.as_str());
        }
        NewWindowResponse::Deny
    }
}

/// The slides, for a second screen. The two pages talk to each other, which they could not from
/// the browser. It is as closed as the main one.
fn audience(
    app: &AppHandle,
    features: NewWindowFeatures,
) -> Result<WebviewWindow, Box<dyn std::error::Error>> {
    static OPENED: AtomicU32 = AtomicU32::new(0);
    let label = format!("audience-{}", OPENED.fetch_add(1, Ordering::Relaxed));
    let blank = WebviewUrl::External(Url::parse("about:blank")?);
    let window = WebviewWindowBuilder::new(app, label, blank)
        .window_features(features)
        .title("ALM, for the audience")
        .background_color(Color(0, 0, 0, 255))
        .theme(Some(Theme::Dark))
        .disable_drag_drop_handler()
        .user_agent(&user_agent(app))
        .on_navigation(navigates(app.clone()))
        .on_new_window(|_, _| NewWindowResponse::Deny)
        .on_permission_request(|_, _| PermissionResponse::Deny)
        .build()?;
    os::strip_bridge(&window)?;
    // Each window has its own menu bar there, and the audience should see only the slides.
    #[cfg(not(target_os = "macos"))]
    drop(window.remove_menu()?);
    Ok(window)
}

/// Closes the window in front. Without the main one there is no app.
pub(crate) fn close(app: &AppHandle) {
    let front = app
        .webview_windows()
        .into_values()
        .find(|window| window.label() != MAIN && window.is_focused().unwrap_or_default());
    match front {
        Some(window) => drop(window.close()),
        None => quit::quit(app),
    }
}

fn screen(monitor: &tauri::Monitor) -> Frame {
    let scale = monitor.scale_factor();
    let (at, size) = (
        monitor.position().to_logical::<f64>(scale),
        monitor.size().to_logical::<f64>(scale),
    );
    Frame {
        x: at.x,
        y: at.y,
        width: size.width,
        height: size.height,
    }
}

#[expect(
    clippy::wildcard_enum_match_arm,
    reason = "Tauri adds events, and most are not for us"
)]
pub(crate) fn changed(window: &Window, event: &WindowEvent) {
    if window.label() != MAIN {
        return;
    }
    let app = window.app_handle();
    match event {
        WindowEvent::CloseRequested { api, .. } => {
            api.prevent_close();
            quit::quit(app);
        }
        WindowEvent::Moved(_) | WindowEvent::Resized(_) => moved(app),
        WindowEvent::Focused(true) => updates::focused(app),
        WindowEvent::Focused(false) => ask_look(app),
        _ => {}
    }
}

fn moved(app: &AppHandle) {
    let (Some(window), Some(memory)) = (main(app), app.try_state::<Memory>()) else {
        return;
    };
    let full = window.is_fullscreen().unwrap_or_default();
    let was = std::mem::replace(&mut memory.kept().full_screen, full);
    if !full && let Some(frame) = frame_of(&window) {
        memory.kept().frame = Some(frame);
    }
    if was != full {
        dress(app);
    }
    write_soon(app);
}

fn frame_of(window: &WebviewWindow) -> Option<Frame> {
    // Windows moves a minimized window far off every screen.
    if cfg!(windows) && window.is_minimized().ok()? {
        return None;
    }
    let scale = window.scale_factor().ok()?;
    let at = window.outer_position().ok()?.to_logical::<f64>(scale);
    let size = window.inner_size().ok()?.to_logical::<f64>(scale);
    Some(Frame {
        x: at.x,
        y: at.y,
        width: size.width,
        height: size.height,
    })
}

/// Writes once a drag has come to rest.
fn write_soon(app: &AppHandle) {
    let app = app.clone();
    let now = app.state::<Memory>().kept().clone();
    drop(tauri::async_runtime::spawn(async move {
        tokio::time::sleep(Duration::from_millis(400)).await;
        let memory = app.state::<Memory>();
        let settled = *memory.kept() == now;
        if settled {
            drop(memory.write());
        }
    }));
}

/// Tells the page's style sheet about the window. See "The Mac app" in the web app's shell.css.
fn dress(app: &AppHandle) {
    let (Some(window), Some(memory)) = (main(app), app.try_state::<Memory>()) else {
        return;
    };
    let kept = memory.kept().clone();
    drop(window.eval(format!(
        "document.documentElement.style.setProperty('--shell-zoom', '{}');\
         document.documentElement.toggleAttribute('data-shell-full', {});",
        kept.zoom, kept.full_screen
    )));
}

/// Goes into full screen, or back. macOS has a menu item of its own for it.
#[cfg(not(target_os = "macos"))]
pub(crate) fn toggle_full_screen(app: &AppHandle) {
    if let Some(window) = main(app) {
        drop(window.set_fullscreen(!window.is_fullscreen().unwrap_or_default()));
    }
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn minimize(app: &AppHandle) {
    if let Some(window) = main(app) {
        drop(window.minimize());
    }
}

#[cfg(not(target_os = "macos"))]
pub(crate) fn toggle_maximized(app: &AppHandle) {
    if let Some(window) = main(app) {
        drop(if window.is_maximized().unwrap_or_default() {
            window.unmaximize()
        } else {
            window.maximize()
        });
    }
}

/// Makes the page larger (1), smaller (-1) or its own size (0).
pub(crate) fn zoom(app: &AppHandle, step: i8) {
    let Some(window) = main(app) else { return };
    let memory = app.state::<Memory>();
    let next = next_zoom(memory.kept().zoom, step);
    memory.kept().zoom = next;
    drop(window.set_zoom(next));
    dress(app);
    write_soon(app);
}

fn next_zoom(now: f64, step: i8) -> f64 {
    match step {
        0 => Some(1.0),
        1.. => ZOOMS.into_iter().find(|zoom| *zoom > now + 0.01),
        _ => ZOOMS.into_iter().rev().find(|zoom| *zoom < now - 0.01),
    }
    .unwrap_or(now)
}

fn ask_look(app: &AppHandle) {
    let Some(window) = main(app) else { return };
    let app = app.clone();
    drop(window.eval_with_callback(LOOK, move |look| keep_look(&app, &look)));
}

/// Takes the answer to `LOOK`. The offline page answers too, in the theme it was given.
pub(crate) fn keep_look(app: &AppHandle, answer: &str) {
    let Some((theme, canvas)) = parse_look(answer) else {
        return;
    };
    let memory = app.state::<Memory>();
    if memory.kept().canvas == canvas && memory.kept().theme == theme {
        return;
    }
    memory.kept().theme = theme;
    memory.kept().canvas = canvas;
    let [red, green, blue] = canvas;
    if let Some(window) = main(app) {
        drop(window.set_background_color(Some(Color(red, green, blue, 255))));
    }
    write_soon(app);
}

fn parse_look(answer: &str) -> Option<(String, [u8; 3])> {
    let text: String = serde_json::from_str(answer).ok()?;
    let mut parts = text.split(',');
    let theme = parts.next().filter(|theme| !theme.is_empty())?.to_owned();
    let mut color = || parts.next()?.parse().ok();
    Some((theme, [color()?, color()?, color()?]))
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn only_the_studios_own_page_may_listen_and_nothing_may_look() {
        let site = Site::new("http://127.0.0.1:4300").unwrap();
        let home = site.page("/");
        let allowed = |page: Option<&Url>, kind: PermissionKind| {
            matches!(may_use(Some(&site), page, kind), PermissionResponse::Allow)
        };
        assert!(allowed(Some(&home), PermissionKind::Microphone));
        assert!(!allowed(None, PermissionKind::Microphone));
        let early = may_use(None, Some(&home), PermissionKind::Microphone);
        assert!(matches!(early, PermissionResponse::Deny));
        for elsewhere in [
            "about:blank",
            "tauri://localhost/index.html",
            "https://evil.test/",
        ] {
            let page = Url::parse(elsewhere).unwrap();
            assert!(
                !allowed(Some(&page), PermissionKind::Microphone),
                "{elsewhere}"
            );
        }
        for kind in [
            PermissionKind::Camera,
            PermissionKind::DisplayCapture,
            PermissionKind::Geolocation,
            PermissionKind::Notifications,
            PermissionKind::Other,
        ] {
            assert!(!allowed(Some(&home), kind));
        }
    }

    #[test]
    fn zoom_walks_the_steps_and_stops_at_the_ends() {
        assert!((next_zoom(1.0, 1) - 1.1).abs() < 0.001);
        assert!((next_zoom(1.1, -1) - 1.0).abs() < 0.001);
        assert!((next_zoom(2.0, 1) - 2.0).abs() < 0.001);
        assert!((next_zoom(0.5, -1) - 0.5).abs() < 0.001);
        assert!((next_zoom(1.5, 0) - 1.0).abs() < 0.001);
    }

    #[test]
    fn reads_the_look_only_from_a_page_that_has_one() {
        assert_eq!(
            parse_look("\"studio-parchment,238,232,221\""),
            Some(("studio-parchment".to_owned(), [238, 232, 221]))
        );
        for none in [
            "",
            "null",
            "\"\"",
            "\",0,0,0\"",
            "\"studio-dark\"",
            "\"studio-dark,999,0,0\"",
        ] {
            assert_eq!(parse_look(none), None, "{none}");
        }
    }
}
