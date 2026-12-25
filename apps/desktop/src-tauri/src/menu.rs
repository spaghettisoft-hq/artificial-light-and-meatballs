//! The menu bar. The page sees a key first, so a menu item runs only for keys ALM leaves alone.

use tauri::menu::{
    AboutMetadata, IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem as Standard, Submenu,
};
use tauri::{AppHandle, Manager, Wry};

use crate::updates::{self, Updates};
use crate::worker::{self, Worker};
use crate::{quit, studio, window};

const UPDATE: &str = "update";
pub(crate) const UPDATE_TITLE: &str = "Check for Updates…";
const WORKER: &str = "worker";
const DIAGNOSTICS: &str = "diagnostics";

pub(crate) fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let item = |id: &str, title: &str, keys: &str| item(app, id, title, keys);
    let line = || Standard::separator(app);
    let edit: [&dyn IsMenuItem<Wry>; 7] = [
        // Ours, so they undo in ALM and not only in the text field.
        &item("undo", "Undo", "CmdOrCtrl+Z")?,
        &item("redo", "Redo", "CmdOrCtrl+Shift+Z")?,
        &line()?,
        &Standard::cut(app, None)?,
        &Standard::copy(app, None)?,
        &Standard::paste(app, None)?,
        &Standard::select_all(app, None)?,
    ];
    let view: [&dyn IsMenuItem<Wry>; 7] = [
        &item("reload", "Reload", "CmdOrCtrl+R")?,
        &line()?,
        &item("zoom-same", "Actual Size", "CmdOrCtrl+0")?,
        &item("zoom-in", "Zoom In", "CmdOrCtrl+=")?,
        &item("zoom-out", "Zoom Out", "CmdOrCtrl+-")?,
        &line()?,
        #[cfg(target_os = "macos")]
        &Standard::fullscreen(app, Some("Enter Full Screen"))?,
        #[cfg(not(target_os = "macos"))]
        &item("full-screen", "Full Screen", "F11")?,
    ];
    let windows = window_menu(app)?;
    Menu::with_items(
        app,
        &[
            &alm_menu(app)?,
            &Submenu::with_items(
                app,
                "File",
                true,
                &[
                    &item("browser", "Open in Browser", "CmdOrCtrl+Shift+O")?,
                    &line()?,
                    &item("close", "Close Window", "CmdOrCtrl+W")?,
                ],
            )?,
            &Submenu::with_items(app, "Edit", true, &edit)?,
            &Submenu::with_items(app, "View", true, &view)?,
            &windows,
            &help_menu(app)?,
        ],
    )
}

/// What is in here works without the page, the server and the database, because that is when somebody needs it.
fn help_menu(app: &AppHandle) -> tauri::Result<Submenu<Wry>> {
    let export = item(app, DIAGNOSTICS, "Export Diagnostics…", "")?;
    let help = Submenu::with_items(app, "Help", true, &[&export])?;
    #[cfg(target_os = "macos")]
    help.set_as_help_menu_for_nsapp()?;
    Ok(help)
}

fn item(app: &AppHandle, id: &str, title: &str, keys: &str) -> tauri::Result<MenuItem<Wry>> {
    let keys = Some(keys).filter(|keys| !keys.is_empty());
    MenuItem::with_id(app, id, title, true, keys)
}

fn alm_menu(app: &AppHandle) -> tauri::Result<Submenu<Wry>> {
    let about = AboutMetadata {
        name: Some("Artificial Light and Meatballs".to_owned()),
        copyright: Some("Spaghettisoft, LLC".to_owned()),
        ..AboutMetadata::default()
    };
    let update = item(app, UPDATE, UPDATE_TITLE, "")?;
    app.state::<Updates>().set_menu_item(update.clone());
    let background = MenuItem::with_id(app, WORKER, worker::START_AGAIN, false, None::<&str>)?;
    app.state::<Worker>().set_menu_item(background.clone());

    let about = Standard::about(
        app,
        Some("About Artificial Light and Meatballs"),
        Some(about),
    )?;
    let line = || Standard::separator(app);
    let alm: &[&dyn IsMenuItem<Wry>] = &[
        &about,
        &update,
        &background,
        &line()?,
        #[cfg(target_os = "macos")]
        &Standard::services(app, None)?,
        #[cfg(target_os = "macos")]
        &line()?,
        #[cfg(target_os = "macos")]
        &Standard::hide(app, Some("Hide ALM"))?,
        #[cfg(target_os = "macos")]
        &Standard::hide_others(app, None)?,
        #[cfg(target_os = "macos")]
        &Standard::show_all(app, None)?,
        #[cfg(target_os = "macos")]
        &line()?,
        // Ours, and not the standard one, so the last words typed reach the disk. See quit.rs.
        &item(app, "quit", "Quit ALM", "CmdOrCtrl+Q")?,
    ];
    Submenu::with_items(app, "ALM", true, alm)
}

#[cfg(target_os = "macos")]
fn window_menu(app: &AppHandle) -> tauri::Result<Submenu<Wry>> {
    let windows = Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &Standard::minimize(app, None)?,
            &Standard::maximize(app, Some("Zoom"))?,
            &Standard::separator(app)?,
            &Standard::bring_all_to_front(app, None)?,
        ],
    )?;
    windows.set_as_windows_menu_for_nsapp()?;
    Ok(windows)
}

/// Both are ours, because Linux has no standard ones.
#[cfg(not(target_os = "macos"))]
fn window_menu(app: &AppHandle) -> tauri::Result<Submenu<Wry>> {
    Submenu::with_items(
        app,
        "Window",
        true,
        &[
            &item(app, "minimize", "Minimize", "")?,
            &item(app, "maximize", "Maximize", "")?,
        ],
    )
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri's callback gives the event away"
)]
pub(crate) fn chosen(app: &AppHandle, event: MenuEvent) {
    run(app, event.id().as_ref());
}

pub(crate) fn run(app: &AppHandle, id: &str) {
    match id {
        UPDATE => updates::asked(app),
        WORKER => worker::start(app),
        DIAGNOSTICS => studio::export_diagnostics(app),
        "quit" => quit::quit(app),
        "close" => window::close(app),
        "undo" => press(app, false),
        "redo" => press(app, true),
        "reload" => studio::reload(app),
        "zoom-same" => window::zoom(app, 0),
        "zoom-in" => window::zoom(app, 1),
        "zoom-out" => window::zoom(app, -1),
        #[cfg(not(target_os = "macos"))]
        "full-screen" => window::toggle_full_screen(app),
        #[cfg(not(target_os = "macos"))]
        "minimize" => window::minimize(app),
        #[cfg(not(target_os = "macos"))]
        "maximize" => window::toggle_maximized(app),
        "browser" => studio::open_in_browser(app),
        _ => {}
    }
}

/// Gives the page its keys for undo. What it does not want goes to the text field that has the caret.
fn press(app: &AppHandle, redo: bool) {
    let Some(window) = window::main(app) else {
        return;
    };
    let command = if redo { "redo" } else { "undo" };
    let held = if cfg!(target_os = "macos") {
        "metaKey"
    } else {
        "ctrlKey"
    };
    drop(window.eval(format!(
        "(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', \
         {{ key: 'z', code: 'KeyZ', {held}: true, shiftKey: {redo}, bubbles: true, cancelable: true }})) \
         && document.execCommand('{command}');"
    )));
}
