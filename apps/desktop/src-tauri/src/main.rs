//! ALM for Mac: one window on the live studio, and the parts of an app a web page cannot be.
//!
//! The page runs with no bridge to this code. See `mac::strip_bridge`.

mod downloads;
#[cfg(feature = "drive")]
mod drive;
mod mac;
mod memory;
mod menu;
mod place;
mod quit;
mod studio;
mod updates;
mod window;

use tauri::{Manager, RunEvent};

#[expect(
    clippy::wildcard_enum_match_arm,
    reason = "Tauri adds events, and most are not for us"
)]
fn main() -> tauri::Result<()> {
    let context = tauri::generate_context!();
    if mac::focus_running_copy(&context.config().identifier) {
        return Ok(());
    }
    updates::use_ring();

    let app = tauri::Builder::default()
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(studio::Studio::new()?)
        .manage(updates::Updates::default())
        .manage(downloads::Downloads::default())
        .manage(quit::Leaving::default())
        .menu(menu::build)
        .on_menu_event(menu::chosen)
        .on_window_event(window::changed)
        // The page's own process died. Everything typed is on disk, so it opens where it was.
        .on_web_content_process_terminate(|webview| drop(webview.reload()))
        .setup(|app| {
            window::open(app.handle())?;
            studio::start(app.handle());
            updates::start(app.handle());
            #[cfg(feature = "drive")]
            drive::listen(app.handle())?;
            Ok(())
        })
        .build(context)?;

    app.run(|app, event| match event {
        RunEvent::Opened { urls } => {
            if let Some(link) = urls.first() {
                studio::open_link(app, link);
            }
        }
        RunEvent::Reopen { .. } => {
            if let Some(window) = app.get_webview_window(window::MAIN) {
                drop(window.show());
            }
        }
        RunEvent::Exit => quit::last_chance(app),
        _ => {}
    });
    Ok(())
}
