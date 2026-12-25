//! Linux. The page is in `WebKitGTK`, and the app may run from an `AppImage`.

use std::cell::Cell;
use std::ffi::{OsStr, OsString};
use std::fs;
use std::io::Write;
use std::path::Path;
use std::process::{Command, Stdio};
use std::sync::atomic::{AtomicBool, Ordering};

use gtk::prelude::*;
use tauri::webview::WebviewWindowBuilder;
use tauri::{AppHandle, Manager, Wry};
use tauri_plugin_deep_link::DeepLinkExt;

use super::Question;
use crate::window;

/// How the app names the system to the web app.
pub(crate) const NAME: &str = "linux";
/// What a message calls the machine.
pub(crate) const MACHINE: &str = "this computer";
/// The kinds of file an update may be.
pub(crate) const UPDATES: &[&str] = &[".AppImage", ".deb"];

/// What the start script of an `AppImage` sets without naming its folder in it.
const ITS_OWN: [&str; 7] = [
    "APPDIR",
    "APPIMAGE",
    "ARGV0",
    "OWD",
    "GDK_BACKEND",
    "GTK_THEME",
    "GST_REGISTRY_REUSE_PLUGIN_SCANNER",
];

/// Whether the page can play ALM's films: H.264 pictures and AAC sound.
const PLAYS: &str = r#"!!document.createElement("video").canPlayType('video/mp4; codecs="avc1.640028, mp4a.40.2"')"#;
const PACMAN: &str = "sudo pacman -S --needed gst-libav gst-plugins-good gst-plugins-bad";
const APT: &str =
    "sudo apt install gstreamer1.0-libav gstreamer1.0-plugins-good gstreamer1.0-plugins-bad";

/// What `WebKitGTK` sends.
pub(crate) fn browser() -> String {
    format!(
        "Mozilla/5.0 (X11; Linux {}) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/26.0 Safari/605.1.15",
        std::env::consts::ARCH
    )
}

/// The window keeps the title bar its desktop gives it.
pub(crate) const fn chrome(
    builder: WebviewWindowBuilder<'_, Wry, AppHandle>,
) -> WebviewWindowBuilder<'_, Wry, AppHandle> {
    builder
}

/// Asks on the window, and gives `answered` the number of the button. Closing it is the last one.
pub(crate) fn ask(
    app: &AppHandle,
    question: Question,
    answered: impl FnOnce(usize) + Send + 'static,
) {
    let owner = app.clone();
    drop(app.run_on_main_thread(move || {
        let window = window::main(&owner).and_then(|window| window.gtk_window().ok());
        let dialog = gtk::MessageDialog::builder()
            .modal(true)
            .text(&question.title)
            .secondary_text(&question.detail)
            .build();
        dialog.set_transient_for(window.as_ref());
        for (number, title) in (0_u16..).zip(&question.buttons) {
            dialog.add_button(title, gtk::ResponseType::Other(number));
        }
        let last = question.buttons.len().saturating_sub(1);
        // Return presses this one. When it must not answer, that is the last, which does nothing.
        let first = if question.return_answers { 0 } else { last };
        if let Ok(first) = u16::try_from(first) {
            dialog.set_default_response(gtk::ResponseType::Other(first));
            if let Some(button) = dialog.widget_for_response(gtk::ResponseType::Other(first)) {
                button.grab_focus();
            }
        }
        let answered = Cell::new(Some(answered));
        dialog.connect_response(move |dialog, response| {
            let Some(answered) = answered.take() else {
                return;
            };
            dialog.close();
            let button = if let gtk::ResponseType::Other(number) = response {
                usize::from(number)
            } else {
                last
            };
            answered(button);
        });
        dialog.show_all();
    }));
}

/// Opens an address in the app the desktop picks for it.
pub(crate) fn open(address: &str) {
    run_open(OsStr::new(address));
}

/// Shows a file in the file manager, or its folder if there is none that can point at a file.
pub(crate) fn reveal(file: &Path) {
    let file = file.to_owned();
    drop(tauri::async_runtime::spawn_blocking(move || {
        if tauri_plugin_opener::reveal_item_in_dir(&file).is_err()
            && let Some(folder) = file.parent()
        {
            run_open(folder.as_os_str());
        }
    }));
}

fn run_open(what: &OsStr) {
    if let Ok(mut child) = program("xdg-open").arg(what).spawn() {
        drop(tauri::async_runtime::spawn_blocking(move || {
            drop(child.wait());
        }));
    }
}

/// Opens this app again once it is gone.
pub(crate) fn reopen(app: &AppHandle) -> Option<Command> {
    let script = r#"while kill -0 "$0" 2>/dev/null; do sleep 0.05; done; exec "$1""#;
    let mut command = program("/bin/sh");
    command
        .args(["-c", script, &std::process::id().to_string()])
        .arg(tauri::process::current_binary(&app.env()).ok()?)
        .stdin(Stdio::null())
        .stdout(Stdio::null())
        .stderr(Stdio::null());
    Some(command)
}

/// A program to run with the system's own libraries. Every child starts here, or in an `AppImage` it would
/// load the wrong ones and fail. The worker does too, because it starts the system's browser and `FFmpeg`.
pub(crate) fn program(name: impl AsRef<OsStr>) -> Command {
    let mut command = Command::new(name);
    let vars: Vec<_> = std::env::vars_os().collect();
    for (name, value) in outside(&vars) {
        match value {
            Some(value) => command.env(name, value),
            None => command.env_remove(name),
        };
    }
    command
}

/// What to change in the environment to undo the start script of an `AppImage`. It puts its own
/// folders in front of lists such as `LD_LIBRARY_PATH`, `GST_PLUGIN_PATH` and `XDG_DATA_DIRS`, so
/// what was there before is what is left without them. Nothing left, or `None`, unsets the name.
fn outside(vars: &[(OsString, OsString)]) -> Vec<(&OsStr, Option<OsString>)> {
    let Some((_, folder)) = vars
        .iter()
        .find(|(name, folder)| name == "APPDIR" && !folder.is_empty())
    else {
        return Vec::new();
    };
    vars.iter()
        .filter_map(|(name, value)| {
            if ITS_OWN.iter().any(|own| name == own) {
                return Some((name.as_os_str(), None));
            }
            let all: Vec<_> = std::env::split_paths(value).collect();
            let kept: Vec<_> = all
                .iter()
                .filter(|path| !path.starts_with(folder))
                .collect();
            if kept.len() == all.len() {
                return None;
            }
            let left = std::env::join_paths(kept)
                .ok()
                .filter(|left| !left.is_empty());
            Some((name.as_os_str(), left))
        })
        .collect()
}

/// An `AppImage` has no installer that tells the desktop about `alm://`, so it does so itself.
pub(crate) fn register_links(app: &AppHandle) {
    if app.env().appimage.is_none() {
        return;
    }
    let app = app.clone();
    drop(tauri::async_runtime::spawn_blocking(move || {
        drop(app.deep_link().register_all());
    }));
}

/// `WebKitGTK` plays films with what the system has. Says once what to install when that is not
/// enough.
pub(crate) fn check_codecs(app: &AppHandle) {
    static ASKED: AtomicBool = AtomicBool::new(false);
    let Some(window) = window::main(app).filter(|_| !ASKED.swap(true, Ordering::Relaxed)) else {
        return;
    };
    let app = app.clone();
    drop(window.eval_with_callback(PLAYS, move |plays| {
        if plays != "false" {
            return;
        }
        let hint = install_hint(&fs::read_to_string("/etc/os-release").unwrap_or_default());
        drop(writeln!(
            std::io::stderr(),
            "ALM cannot play films here. H.264 or AAC is missing. {hint}"
        ));
        super::tell(
            &app,
            Question::note(
                "ALM cannot play films here yet.",
                &format!("The parts that play H.264 and AAC are missing. {hint}"),
            ),
        );
    }));
}

/// The command for the system that `/etc/os-release` names, or both when it is another.
fn install_hint(release: &str) -> String {
    let family: Vec<_> = release
        .lines()
        .filter_map(|line| {
            line.strip_prefix("ID=")
                .or_else(|| line.strip_prefix("ID_LIKE="))
        })
        .flat_map(|names| names.trim_matches(['"', '\'']).split_whitespace())
        .collect();
    let is = |name: &str| family.contains(&name);
    let command = if is("arch") {
        PACMAN.to_owned()
    } else if is("debian") || is("ubuntu") {
        APT.to_owned()
    } else {
        format!("{PACMAN}\nor\n{APT}")
    };
    format!("Run this, then open ALM again:\n{command}")
}

#[cfg(test)]
mod tests {
    use super::*;

    fn vars(all: &[(&str, &str)]) -> Vec<(OsString, OsString)> {
        all.iter()
            .map(|(name, value)| (name.into(), value.into()))
            .collect()
    }

    #[test]
    fn a_child_gets_back_the_environment_from_before_the_appimage() {
        let vars = vars(&[
            ("APPDIR", "/tmp/.mount_ALMx"),
            ("APPIMAGE", "/opt/ALM.AppImage"),
            ("LD_LIBRARY_PATH", "/tmp/.mount_ALMx/usr/lib:/opt/cuda/lib"),
            (
                "GST_PLUGIN_SYSTEM_PATH_1_0",
                "/tmp/.mount_ALMx/usr/lib/gstreamer-1.0",
            ),
            ("GST_REGISTRY_REUSE_PLUGIN_SCANNER", "no"),
            (
                "GDK_PIXBUF_MODULE_FILE",
                "/tmp/.mount_ALMx/usr/lib/loaders.cache",
            ),
            ("GDK_BACKEND", "x11"),
            (
                "XDG_DATA_DIRS",
                "/tmp/.mount_ALMx/usr/share:/usr/local/share:/usr/share",
            ),
            ("PATH", "/usr/bin:/bin"),
            ("DBUS_SESSION_BUS_ADDRESS", "unix:path=/run/user/1000/bus"),
            ("LIKE_IT", "/tmp/.mount_ALMx2/usr"),
        ]);
        let changes: Vec<_> = outside(&vars)
            .into_iter()
            .map(|(name, value)| (name.to_str().unwrap(), value))
            .collect();
        assert_eq!(
            changes,
            [
                ("APPDIR", None),
                ("APPIMAGE", None),
                ("LD_LIBRARY_PATH", Some("/opt/cuda/lib".into())),
                ("GST_PLUGIN_SYSTEM_PATH_1_0", None),
                ("GST_REGISTRY_REUSE_PLUGIN_SCANNER", None),
                ("GDK_PIXBUF_MODULE_FILE", None),
                ("GDK_BACKEND", None),
                ("XDG_DATA_DIRS", Some("/usr/local/share:/usr/share".into())),
            ]
        );
    }

    #[test]
    fn nothing_changes_outside_an_appimage() {
        for folder in [&[][..], &[("APPDIR", "")]] {
            let mut all = vars(&[("LD_LIBRARY_PATH", "/opt/lib"), ("GDK_BACKEND", "wayland")]);
            all.extend(vars(folder));
            assert_eq!(outside(&all), []);
        }
    }

    #[test]
    fn the_hint_fits_the_system() {
        for (release, arch, debian) in [
            ("NAME=\"Arch Linux\"\nID=arch\n", true, false),
            ("ID=omarchy\nID_LIKE=arch\n", true, false),
            ("ID=debian\n", false, true),
            ("ID=linuxmint\nID_LIKE=\"ubuntu debian\"\n", false, true),
            ("ID=fedora\n", true, true),
            ("", true, true),
        ] {
            let hint = install_hint(release);
            assert_eq!(hint.contains("pacman -S"), arch, "{release}");
            assert_eq!(hint.contains("apt install"), debian, "{release}");
        }
    }
}
