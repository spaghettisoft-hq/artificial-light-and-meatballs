//! The menu bar. The page sees a key first, so a menu item runs only for keys ALM leaves alone.

use tauri::menu::{
    AboutMetadata, IsMenuItem, Menu, MenuEvent, MenuItem, PredefinedMenuItem as Standard, Submenu,
};
use tauri::{AppHandle, Manager, Wry};

use crate::updates::{self, Updates};
use crate::{quit, studio, window};

const UPDATE: &str = "update";
const UPDATE_TITLE: &str = "Check for Updates…";

pub(crate) fn build(app: &AppHandle) -> tauri::Result<Menu<Wry>> {
    let item = |id: &str, title: &str, keys: &str| {
        MenuItem::with_id(
            app,
            id,
            title,
            true,
            Some(keys).filter(|keys| !keys.is_empty()),
        )
    };
    let line = || Standard::separator(app);
    let about = AboutMetadata {
        name: Some("Artificial Light and Meatballs".to_owned()),
        copyright: Some("Spaghettisoft, LLC".to_owned()),
        ..AboutMetadata::default()
    };
    let update = item(UPDATE, UPDATE_TITLE, "")?;
    app.state::<Updates>().set_menu_item(update.clone());

    let alm: [&dyn IsMenuItem<Wry>; 10] = [
        &Standard::about(
            app,
            Some("About Artificial Light and Meatballs"),
            Some(about),
        )?,
        &update,
        &line()?,
        &Standard::services(app, None)?,
        &line()?,
        &Standard::hide(app, Some("Hide ALM"))?,
        &Standard::hide_others(app, None)?,
        &Standard::show_all(app, None)?,
        &line()?,
        // Ours, and not the standard one, so the last words typed reach the disk. See quit.rs.
        &item("quit", "Quit ALM", "Cmd+Q")?,
    ];
    let edit: [&dyn IsMenuItem<Wry>; 7] = [
        // Ours, so they undo in ALM and not only in the text field.
        &item("undo", "Undo", "Cmd+Z")?,
        &item("redo", "Redo", "Cmd+Shift+Z")?,
        &line()?,
        &Standard::cut(app, None)?,
        &Standard::copy(app, None)?,
        &Standard::paste(app, None)?,
        &Standard::select_all(app, None)?,
    ];
    let view: [&dyn IsMenuItem<Wry>; 7] = [
        &item("reload", "Reload", "Cmd+R")?,
        &line()?,
        &item("zoom-same", "Actual Size", "Cmd+0")?,
        &item("zoom-in", "Zoom In", "Cmd+=")?,
        &item("zoom-out", "Zoom Out", "Cmd+-")?,
        &line()?,
        &Standard::fullscreen(app, Some("Enter Full Screen"))?,
    ];
    let windows = window_menu(app)?;
    Menu::with_items(
        app,
        &[
            &Submenu::with_items(app, "ALM", true, &alm)?,
            &Submenu::with_items(
                app,
                "File",
                true,
                &[
                    &item("browser", "Open in Browser", "Cmd+Shift+O")?,
                    &line()?,
                    &item("close", "Close Window", "Cmd+W")?,
                ],
            )?,
            &Submenu::with_items(app, "Edit", true, &edit)?,
            &Submenu::with_items(app, "View", true, &view)?,
            &windows,
        ],
    )
}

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
        "quit" => quit::quit(app),
        "close" => window::close(app),
        "undo" => press(app, false),
        "redo" => press(app, true),
        "reload" => studio::reload(app),
        "zoom-same" => window::zoom(app, 0),
        "zoom-in" => window::zoom(app, 1),
        "zoom-out" => window::zoom(app, -1),
        "browser" => studio::open_in_browser(app),
        _ => {}
    }
}

/// Gives the page Cmd+Z. What it does not want goes to the text field that has the caret.
fn press(app: &AppHandle, redo: bool) {
    let Some(window) = window::main(app) else {
        return;
    };
    let command = if redo { "redo" } else { "undo" };
    drop(window.eval(format!(
        "(document.activeElement ?? document.body).dispatchEvent(new KeyboardEvent('keydown', \
         {{ key: 'z', code: 'KeyZ', metaKey: true, shiftKey: {redo}, bubbles: true, cancelable: true }})) \
         && document.execCommand('{command}');"
    )));
}
