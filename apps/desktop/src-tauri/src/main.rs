//! ALM for the desktop: the studio's server, one window on it, and the parts of an app a web page cannot
//! be. What each system does its own way is in `os.rs`.
//!
//! The page cannot call this code. See `os::strip_bridge`.

mod downloads;
#[cfg(all(feature = "drive", target_os = "macos"))]
mod drive;
mod home;
mod memory;
mod menu;
mod os;
mod place;
mod quit;
mod studio;
mod updates;
mod window;
mod worker;

use tauri::RunEvent;

fn main() -> tauri::Result<()> {
    let context = tauri::generate_context!();
    #[cfg(target_os = "macos")]
    if os::focus_running_copy(&context.config().identifier) {
        return Ok(());
    }
    updates::use_ring();
    alm_api::log();

    let builder = os::plugins(tauri::Builder::default());
    let app = builder
        .plugin(tauri_plugin_updater::Builder::new().build())
        .manage(studio::Studio::default())
        .manage(updates::Updates::default())
        .manage(downloads::Downloads::default())
        .manage(quit::Leaving::default())
        .manage(worker::Worker::default())
        .menu(menu::build)
        .on_menu_event(menu::chosen)
        .on_window_event(window::changed)
        .setup(|app| {
            window::open(app.handle())?;
            studio::start(app.handle());
            updates::start(app.handle());
            #[cfg(not(target_os = "macos"))]
            os::follow_links(app.handle());
            #[cfg(target_os = "linux")]
            os::register_links(app.handle());
            #[cfg(all(feature = "drive", target_os = "macos"))]
            drive::listen(app.handle())?;
            Ok(())
        })
        .build(context)?;

    app.run(|app, event| {
        #[cfg(target_os = "macos")]
        os::opened(app, &event);
        if matches!(event, RunEvent::Exit) {
            quit::last_chance(app);
        }
    });
    Ok(())
}
