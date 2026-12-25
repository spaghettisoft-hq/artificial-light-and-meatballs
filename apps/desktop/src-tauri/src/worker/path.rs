//! Where a Mac's programs are. An app that Finder or the Dock opens gets a `PATH` with nothing but the system's own
//! folders, and the worker has to find the `claude`, `codex` or `ffmpeg` that the director uses in Terminal.

use std::ffi::{OsStr, OsString};
use std::fs;
use std::path::{Path, PathBuf};

/// What macOS gives an app. Only for a start without any `PATH`.
const SYSTEM: &str = "/usr/bin:/bin:/usr/sbin:/sbin";

/// Where Homebrew, npm and the usual managers of Node versions put programs. Not all of them exist.
pub(super) fn usual_folders(home: &Path) -> Vec<PathBuf> {
    let everybodys = ["/opt/homebrew/bin", "/opt/homebrew/sbin", "/usr/local/bin"];
    let own = [
        ".local/bin",
        ".npm-global/bin",
        ".volta/bin",
        ".local/share/mise/shims",
        ".asdf/shims",
    ];
    everybodys
        .map(PathBuf::from)
        .into_iter()
        .chain(own.map(|folder| home.join(folder)))
        .chain(newest_nvm(home))
        .collect()
}

/// Adds each of the `folders` that exists and isn't there yet at the end of `path`, so whatever was found before is
/// still found first.
pub(super) fn enrich_path(path: &OsStr, folders: &[PathBuf]) -> OsString {
    let mut all = if path.is_empty() {
        SYSTEM.into()
    } else {
        path.to_owned()
    };
    for folder in folders {
        let is_there = std::env::split_paths(&all).any(|one| one == *folder);
        // A colon can't be written in a `PATH`.
        let fits = std::env::join_paths([folder]).is_ok();
        if !is_there && fits && folder.is_dir() {
            all.push(":");
            all.push(folder);
        }
    }
    all
}

/// nvm has a folder for each version, and only a shell knows which one is in use.
fn newest_nvm(home: &Path) -> Option<PathBuf> {
    let versions = fs::read_dir(home.join(".nvm/versions/node")).ok()?;
    versions
        .filter_map(|version| {
            let version = version.ok()?;
            let bin = version.path().join("bin");
            let number = number(version.file_name().to_str()?)?;
            bin.is_dir().then_some((number, bin))
        })
        .max()
        .map(|(_, bin)| bin)
}

/// `v24.18.1` as something that can be compared.
fn number(version: &str) -> Option<Vec<u32>> {
    let parts = version.strip_prefix('v')?.split('.');
    parts.map(|part| part.parse().ok()).collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    fn home_with(folders: &[&str]) -> tempfile::TempDir {
        let home = tempfile::tempdir().unwrap();
        for folder in folders {
            fs::create_dir_all(home.path().join(folder)).unwrap();
        }
        home
    }

    #[test]
    fn enrich_path_adds_only_what_exists_and_is_missing_and_after_the_rest() {
        let home = home_with(&["Ann O'Neil/bin", "there/bin"]);
        let at = |folder: &str| home.path().join(folder);
        let folders = [
            at("Ann O'Neil/bin"),
            at("gone/bin"),
            at("there/bin"),
            at("Ann O'Neil/bin"),
        ];
        // One with a slash at its end is the same folder.
        let before = format!("/usr/bin:{}/:/bin", at("there/bin").display());
        let expected = format!("{before}:{}", at("Ann O'Neil/bin").display());
        let once = enrich_path(before.as_ref(), &folders);
        assert_eq!(once, *expected);
        assert_eq!(enrich_path(&once, &folders), once);
        assert_eq!(enrich_path("/usr/bin".as_ref(), &[]), "/usr/bin");
    }

    #[test]
    fn enrich_path_keeps_the_systems_folders_when_there_was_no_path() {
        let home = home_with(&["bin"]);
        let bin = home.path().join("bin");
        let expected = format!("{SYSTEM}:{}", bin.display());
        assert_eq!(enrich_path("".as_ref(), &[bin]), *expected);
    }

    #[test]
    fn enrich_path_leaves_out_a_folder_that_no_path_can_name() {
        let home = home_with(&["a:b"]);
        assert_eq!(
            enrich_path("/bin".as_ref(), &[home.path().join("a:b")]),
            "/bin"
        );
    }

    #[test]
    fn the_usual_folders_have_the_newest_node_of_nvm() {
        let home = home_with(&[
            ".nvm/versions/node/v9.11.2/bin",
            ".nvm/versions/node/v22.3.0/bin",
            ".nvm/versions/node/v22.11.0/bin",
            ".nvm/versions/node/v24.0.0",
            ".nvm/versions/node/system/bin",
        ]);
        let folders = usual_folders(home.path());
        assert_eq!(folders[0], Path::new("/opt/homebrew/bin"));
        assert!(folders.contains(&home.path().join(".local/share/mise/shims")));
        let newest = home.path().join(".nvm/versions/node/v22.11.0/bin");
        assert_eq!(folders.last(), Some(&newest));
        assert_eq!(
            folders
                .iter()
                .filter(|one| one.starts_with(home.path().join(".nvm")))
                .count(),
            1
        );
        assert_eq!(
            usual_folders(home_with(&[]).path()).len(),
            folders.len() - 1
        );
    }
}
