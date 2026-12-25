//! Small files beside the database that only this user may read. Each is there whole or not at all.

use std::fs::{self, File};
use std::io::{self, Write};
use std::path::Path;

/// Puts `text` where `path` says, in place of what was there.
pub(crate) fn write(path: &Path, text: &str) -> io::Result<()> {
    let mut name = path.file_name().unwrap_or_default().to_owned();
    name.push(".new");
    let fresh = path.with_file_name(name);
    // One that a crash left behind may be open to others.
    match fs::remove_file(&fresh) {
        Err(error) if error.kind() != io::ErrorKind::NotFound => return Err(error),
        _ => {}
    }
    let written = fill(&fresh, text).and_then(|()| fs::rename(&fresh, path));
    if written.is_err() {
        // The reason it failed says more than a failure to tidy up.
        drop(fs::remove_file(&fresh));
    }
    written
}

fn fill(path: &Path, text: &str) -> io::Result<()> {
    let mut file = create(path)?;
    file.write_all(text.as_bytes())?;
    file.sync_all()
}

/// An empty file that nobody else could open, not even for a moment.
#[cfg(unix)]
fn create(path: &Path) -> io::Result<File> {
    use std::os::unix::fs::OpenOptionsExt;

    File::options()
        .write(true)
        .create_new(true)
        .mode(0o600)
        .open(path)
}

/// An empty file whose list of who may open it has only its owner. It is closed to others before anything
/// is written to it.
#[cfg(windows)]
fn create(path: &Path) -> io::Result<File> {
    use std::os::windows::process::CommandExt;

    const CREATE_NO_WINDOW: u32 = 0x0800_0000;
    /// "Owner rights", by the number Windows has for it, because its name depends on the language.
    const OWNER: &str = "*S-1-3-4:F";

    let file = File::create_new(path)?;
    let closed = std::process::Command::new(icacls())
        .arg(path)
        .args(["/inheritance:r", "/grant:r", OWNER])
        .creation_flags(CREATE_NO_WINDOW)
        .output()?;
    if !closed.status.success() {
        return Err(io::Error::new(
            io::ErrorKind::PermissionDenied,
            "Windows did not close the file to others",
        ));
    }
    Ok(file)
}

/// Windows' own program, by its whole path. A search could find another one of that name.
#[cfg(windows)]
fn icacls() -> std::path::PathBuf {
    #[expect(
        clippy::disallowed_methods,
        reason = "it says where Windows is, and is no setting of ALM's"
    )]
    let windows = std::env::var_os("SystemRoot").map(std::path::PathBuf::from);
    windows
        .filter(|folder| folder.is_absolute())
        .unwrap_or_else(|| r"C:\Windows".into())
        .join("System32")
        .join("icacls.exe")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_text_that_cannot_take_its_place_leaves_nothing_behind() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("port");
        fs::create_dir(&path).unwrap();
        assert!(write(&path, "one").is_err());
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
    }

    #[test]
    fn a_new_text_takes_the_place_of_the_old_one_and_stays_private() {
        let folder = tempfile::tempdir().unwrap();
        let path = folder.path().join("port");
        fs::write(folder.path().join("port.new"), "left by a crash").unwrap();
        for text in ["one", "two"] {
            write(&path, text).unwrap();
            assert_eq!(fs::read_to_string(&path).unwrap(), text);
        }
        assert_eq!(fs::read_dir(folder.path()).unwrap().count(), 1);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let mode = fs::metadata(&path).unwrap().permissions().mode();
            assert_eq!(mode & 0o777, 0o600);
        }
    }
}
