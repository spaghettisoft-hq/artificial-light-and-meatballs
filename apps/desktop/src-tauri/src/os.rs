//! What each system does its own way. The rest of the app calls these, and never asks where it is.

#[cfg(target_os = "linux")]
mod linux;
#[cfg(target_os = "macos")]
mod mac;
#[cfg(not(target_os = "macos"))]
mod shared;
#[cfg(windows)]
mod windows;

#[cfg(target_os = "linux")]
pub(crate) use linux::*;
#[cfg(target_os = "macos")]
pub(crate) use mac::*;
#[cfg(not(target_os = "macos"))]
pub(crate) use shared::*;
#[cfg(windows)]
pub(crate) use windows::*;

use tauri::AppHandle;

/// One short question on the window, with the answer that does something first.
#[derive(Debug, Clone)]
pub(crate) struct Question {
    pub(crate) title: String,
    pub(crate) detail: String,
    pub(crate) buttons: Vec<&'static str>,
    /// Return presses the first button. Not for a question that arrives by itself, because
    /// the director may be typing.
    pub(crate) return_answers: bool,
}

impl Question {
    pub(crate) fn note(title: &str, detail: &str) -> Self {
        Self {
            title: title.to_owned(),
            detail: detail.to_owned(),
            buttons: vec!["OK"],
            return_answers: true,
        }
    }
}

pub(crate) fn tell(app: &AppHandle, note: Question) {
    ask(app, note, |_| ());
}

#[cfg(test)]
mod tests {
    use tauri::ipc::{CallbackFn, InvokeBody};
    use tauri::test::{INVOKE_KEY, get_ipc_response, mock_builder};
    use tauri::webview::{InvokeRequest, WebviewWindowBuilder};

    /// The web app takes any browser with "Mac" in its name for a Mac, and gives it Command keys.
    #[test]
    fn only_a_mac_calls_itself_one() {
        assert_eq!(super::browser().contains("Mac"), cfg!(target_os = "macos"));
        assert_eq!(super::NAME == "mac", cfg!(target_os = "macos"));
    }

    /// On Windows and Linux Tauri's bridge stays in the page, so this is the lock that holds.
    #[test]
    fn the_page_may_call_nothing() {
        let app = mock_builder()
            .build(tauri::generate_context!(test = true))
            .unwrap();
        let page = WebviewWindowBuilder::new(&app, "main", tauri::WebviewUrl::default())
            .build()
            .unwrap();
        for origin in [
            "tauri://localhost",
            "http://tauri.localhost",
            "http://127.0.0.1:4300",
        ] {
            for command in [
                "plugin:app|version",
                "plugin:event|listen",
                "plugin:window|close",
                "plugin:webview|create_webview_window",
                "plugin:path|resolve_directory",
                "plugin:updater|check",
                "plugin:deep-link|register",
                "anything",
            ] {
                let request = InvokeRequest {
                    cmd: command.to_owned(),
                    callback: CallbackFn(0),
                    error: CallbackFn(1),
                    url: origin.parse().unwrap(),
                    body: InvokeBody::default(),
                    headers: tauri::http::HeaderMap::default(),
                    invoke_key: INVOKE_KEY.to_owned(),
                };
                let refused = get_ipc_response(&page, request).unwrap_err().to_string();
                // A plugin that was let in could also answer "not found", so only the lock will do.
                let locked = refused.contains("not allowed");
                let missing = !command.starts_with("plugin:") && refused.contains("not found");
                assert!(locked || missing, "{origin} {command}: {refused}");
            }
        }
    }
}
