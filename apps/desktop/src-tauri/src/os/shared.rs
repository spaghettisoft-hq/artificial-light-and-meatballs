//! What Windows and Linux do the same way.

use tauri::{AppHandle, Builder, WebviewWindow, Wry};
use tauri_plugin_deep_link::DeepLinkExt;

use crate::{studio, window};

/// Keeps ALM to one copy, and takes `alm://` links. A link starts a second copy, which hands it
/// to the first and ends. The check for that copy has to be the first plugin.
pub(crate) fn plugins(builder: Builder<Wry>) -> Builder<Wry> {
    builder
        .plugin(tauri_plugin_single_instance::init(|app, _, _| {
            focus_running_copy(app);
        }))
        .plugin(tauri_plugin_deep_link::init())
}

/// Brings this copy to the front, because another was started.
fn focus_running_copy(app: &AppHandle) {
    if let Some(window) = window::main(app) {
        drop(window.unminimize());
        drop(window.show());
        drop(window.set_focus());
    }
}

/// Goes where `alm://` links lead, beginning with the one that started the app.
pub(crate) fn follow_links(app: &AppHandle) {
    let links = app.deep_link();
    if let Ok(Some(urls)) = links.get_current()
        && let Some(link) = urls.first()
    {
        studio::open_link(app, link);
    }
    let owner = app.clone();
    links.on_open_url(move |event| {
        if let Some(link) = event.urls().first() {
            studio::open_link(&owner, link);
        }
    });
}

/// Leaves Tauri's scripts in the page, because only macOS has a call that takes them out. They
/// can do nothing: the app has no command, and grants no page permission to call one. The test
/// `the_page_may_call_nothing` holds it to that.
#[expect(clippy::unnecessary_wraps, reason = "on a Mac it can fail")]
pub(crate) const fn strip_bridge(_shell: &WebviewWindow) -> Result<(), &'static str> {
    Ok(())
}
