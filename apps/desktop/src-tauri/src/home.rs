//! The folder with the director's films: `data` has the database and what belongs to it, and `media` the
//! files.

use std::path::PathBuf;

use tauri::{AppHandle, Manager};

/// Such as `~/Library/Application Support/spaghettisoft/alm` on a Mac, `%LOCALAPPDATA%` in place of the
/// first part on Windows, and `~/.local/share` on Linux.
#[cfg(not(feature = "drive"))]
pub(crate) fn folder(app: &AppHandle) -> tauri::Result<PathBuf> {
    let system = app.path().local_data_dir()?;
    Ok(system.join("spaghettisoft").join("alm"))
}

/// A test never comes near anybody's films. It names a folder of its own in `ALM_DATA_DIR`, or gets one
/// beside the rest of what the test app keeps.
#[cfg(feature = "drive")]
pub(crate) fn folder(app: &AppHandle) -> tauri::Result<PathBuf> {
    #[expect(
        clippy::disallowed_methods,
        reason = "this is the one place that reads it"
    )]
    let named = std::env::var_os("ALM_DATA_DIR").filter(|folder| !folder.is_empty());
    match named {
        Some(folder) => Ok(folder.into()),
        None => Ok(app.path().app_local_data_dir()?.join("alm")),
    }
}
