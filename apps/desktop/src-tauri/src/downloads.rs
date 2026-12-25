//! Files go to Downloads under their own name, and the file manager shows them. A download has its real name
//! only once all of it is there. One that ALM makes itself is in memory already, and is written under its real name.

use std::fs::{self, File, OpenOptions};
use std::io::{self, ErrorKind, Write as _};
use std::path::{Path, PathBuf};
use std::sync::{Mutex, PoisonError};

use tauri::webview::DownloadEvent;
use tauri::{Manager, Url, Webview};

use crate::os::{self, Question};

#[derive(Debug, Default)]
pub(crate) struct Downloads(Mutex<Vec<Going>>);

#[derive(Debug)]
struct Going {
    url: Url,
    part: PathBuf,
    done: PathBuf,
    /// Whether it worked, once the system has said so.
    ended: Option<bool>,
}

#[expect(
    clippy::needless_pass_by_value,
    reason = "Tauri's callback gives the event away"
)]
pub(crate) fn handle(webview: Webview, event: DownloadEvent<'_>) -> bool {
    let downloads = webview.state::<Downloads>();
    let mut going = downloads.0.lock().unwrap_or_else(PoisonError::into_inner);
    match event {
        DownloadEvent::Requested { url, destination } => {
            let Some(folder) = destination.parent() else {
                return false;
            };
            let name = name_for(&url, destination);
            let taken = |path: &Path| {
                // A part that a crash left behind would make this download fail.
                path.exists()
                    || part_of(path).exists()
                    || going.iter().any(|each| each.done == path)
            };
            let done = free_path(folder, &name, taken);
            *destination = part_of(&done);
            going.push(Going {
                url,
                part: destination.clone(),
                done,
                ended: None,
            });
        }
        DownloadEvent::Finished { url, success, .. } => {
            let size = |part: &Path| fs::metadata(part).map_or(0, |file| file.len());
            for (each, whole) in end(&mut going, &url, success, size) {
                if whole && fs::rename(&each.part, &each.done).is_ok() {
                    os::reveal(&each.done);
                } else {
                    drop(fs::remove_file(&each.part));
                    os::tell(webview.app_handle(), failed(&each.done));
                }
            }
        }
        _ => {}
    }
    true
}

/// Puts a file that ALM made itself into `folder`, and says where it is.
pub(crate) fn keep(folder: &Path, name: &str, bytes: &[u8]) -> io::Result<PathBuf> {
    fs::create_dir_all(folder)?;
    let (done, mut file) = claim(folder, name)?;
    let written = file.write_all(bytes);
    // Windows keeps the name of a removed file until nobody has it open.
    drop(file);
    if let Err(error) = written {
        // Half of one is worth nothing, and why it failed says more than a failure to tidy up.
        drop(fs::remove_file(&done));
        return Err(error);
    }
    Ok(done)
}

/// Takes the first name that is free, and opens the file. The system makes it only if it isn't there yet, so of two at
/// the same moment only one gets a name, and nothing that is there is ever replaced.
///
/// It never makes a file just to see whether it can. Windows refuses a name for a moment after its file is removed, and
/// whoever tries that name next would fail.
fn claim(folder: &Path, name: &str) -> io::Result<(PathBuf, File)> {
    for done in names(folder, name) {
        // A download is on its way there, or a crash left it behind.
        if part_of(&done).try_exists()? {
            continue;
        }
        match OpenOptions::new().write(true).create_new(true).open(&done) {
            Err(error) if error.kind() == ErrorKind::AlreadyExists => {}
            file => return Ok((done, file?)),
        }
    }
    Err(ErrorKind::AlreadyExists.into())
}

fn part_of(done: &Path) -> PathBuf {
    let mut part = done.as_os_str().to_owned();
    part.push(".download");
    part.into()
}

/// Notes that a download of `url` ended, and returns those that can be settled, each with whether
/// it is whole.
///
/// The system names only the address, so with two of one file on the way nobody can say which ended.
/// They wait for each other. Then as many as worked are whole, and those are the largest, because
/// one address is one file.
fn end(
    going: &mut Vec<Going>,
    url: &Url,
    success: bool,
    size: impl Fn(&Path) -> u64,
) -> Vec<(Going, bool)> {
    let same = |each: &&mut Going| each.url == *url && each.ended.is_none();
    if let Some(each) = going.iter_mut().find(same) {
        each.ended = Some(success);
    }
    if going
        .iter()
        .any(|each| each.url == *url && each.ended.is_none())
    {
        return Vec::new();
    }
    let mut ended: Vec<Going> = going.extract_if(.., |each| each.url == *url).collect();
    let worked = ended.iter().filter(|each| each.ended == Some(true)).count();
    ended.sort_by_key(|each| std::cmp::Reverse(size(&each.part)));
    ended
        .into_iter()
        .enumerate()
        .map(|(at, each)| (each, at < worked))
        .collect()
}

fn failed(file: &Path) -> Question {
    let name = file.file_name().unwrap_or_default().to_string_lossy();
    Question::note(
        &format!("“{name}” did not download."),
        &format!(
            "The connection to the studio broke, or {} is out of space. Nothing was kept. Try it again.",
            os::MACHINE
        ),
    )
}

/// ALM puts a file's name in its address. Anything else keeps the name the server gave it.
fn name_for(url: &Url, suggested: &Path) -> String {
    let named = url
        .query_pairs()
        .find(|(key, _)| key == "name")
        .map(|(_, name)| name.into_owned());
    let name = named.unwrap_or_else(|| {
        suggested
            .file_name()
            .unwrap_or_default()
            .to_string_lossy()
            .into_owned()
    });
    safe_name(&name, cfg!(windows))
}

/// `name` as a file may have it. Windows forbids far more than the others.
fn safe_name(name: &str, windows: bool) -> String {
    // A slash would leave the folder, a colon is a slash to Finder, and a dot hides the file.
    let forbidden = |each: char| {
        matches!(each, '/' | ':' | '\0')
            || windows
                && (each.is_control() || matches!(each, '<' | '>' | '"' | '|' | '?' | '*' | '\\'))
    };
    let safe = name.replace(forbidden, "-");
    let mut safe = safe.trim_start_matches('.').trim();
    if windows {
        // It drops these from the end by itself, and the file would then have another name.
        safe = safe.trim_end_matches(|each: char| each == '.' || each.is_whitespace());
    }
    if safe.is_empty() {
        "ALM download".to_owned()
    } else if windows && is_device(safe) {
        format!("_{safe}")
    } else {
        safe.to_owned()
    }
}

/// Whether Windows takes `name` for a device, such as the printer, which it does whatever comes
/// after the first dot.
fn is_device(name: &str) -> bool {
    let stem = name.split('.').next().unwrap_or_default();
    let stem = stem.trim_end().to_ascii_uppercase();
    let port = |rest: &str| {
        let mut rest = rest.chars();
        // It reads the small raised digits as digits too.
        matches!(rest.next(), Some('1'..='9' | '¹' | '²' | '³')) && rest.next().is_none()
    };
    matches!(
        stem.as_str(),
        "CON" | "PRN" | "AUX" | "NUL" | "CONIN$" | "CONOUT$"
    ) || ["COM", "LPT"]
        .iter()
        .any(|kind| stem.strip_prefix(kind).is_some_and(port))
}

fn free_path(folder: &Path, name: &str, taken: impl Fn(&Path) -> bool) -> PathBuf {
    let free = names(folder, name).find(|path| !taken(path));
    free.unwrap_or_else(|| folder.join(name))
}

/// "Cut.mp4", then "Cut 2.mp4", as Finder does it.
fn names(folder: &Path, name: &str) -> impl Iterator<Item = PathBuf> {
    let (stem, dot, extension) = match name.rsplit_once('.') {
        Some((stem, extension)) => (stem, ".", extension),
        None => (name, "", ""),
    };
    let more =
        (2_u32..=9999).map(move |count| folder.join(format!("{stem} {count}{dot}{extension}")));
    std::iter::once(folder.join(name)).chain(more)
}

#[cfg(test)]
mod tests {
    use super::*;

    fn name(address: &str) -> String {
        name_for(&Url::parse(address).unwrap(), Path::new("/d/sent.bin"))
    }

    #[test]
    fn files_keep_their_name_and_stay_in_the_folder() {
        assert_eq!(
            name("https://alm.test/media/ab?name=Cut%204.1%20%E2%80%94%20final.mp4"),
            "Cut 4.1 — final.mp4"
        );
        assert_eq!(name("https://alm.test/media/ab"), "sent.bin");
        assert_eq!(
            name("https://alm.test/media/ab?name=..%2F..%2F.zshrc"),
            "-..-.zshrc"
        );
        assert_eq!(name("https://alm.test/media/ab?name=.zshrc"), "zshrc");
        assert_eq!(name("https://alm.test/media/ab?name=..."), "ALM download");
    }

    #[test]
    fn windows_gets_only_names_it_can_keep() {
        for (name, kept) in [
            ("Cut 4.1 — final.mp4", "Cut 4.1 — final.mp4"),
            ("what? <a|b> \"c\" *.mp4", "what- -a-b- -c- -.mp4"),
            ("..\\..\\evil.exe", "-..-evil.exe"),
            ("C:\\Windows\\x.dll", "C--Windows-x.dll"),
            ("film.mp4:stream", "film.mp4-stream"),
            ("a\tb\nc\u{1f}d\u{7f}.mp4", "a-b-c-d-.mp4"),
            ("film.mp4. . ", "film.mp4"),
            ("film...", "film"),
            (" . . ", "ALM download"),
            ("", "ALM download"),
        ] {
            assert_eq!(safe_name(name, true), kept, "{name:?}");
        }
    }

    #[test]
    fn windows_never_mistakes_a_file_for_a_device() {
        let numbered = ["COM", "LPT"]
            .iter()
            .flat_map(|kind| (1..=9).map(move |number| format!("{kind}{number}")));
        let named = [
            "CON", "PRN", "AUX", "NUL", "COM¹", "LPT³", "CONIN$", "CONOUT$",
        ];
        for device in numbered.chain(named.map(str::to_owned)) {
            for name in [
                device.clone(),
                device.to_lowercase(),
                format!("{device}.mp4"),
                format!("{device}.tar.gz"),
                format!("{device} .txt"),
            ] {
                assert_eq!(safe_name(&name, true), format!("_{name}"));
            }
            // The end goes first, and what is left is a device.
            assert_eq!(
                safe_name(&format!("{device}. "), true),
                format!("_{device}")
            );
        }
        for fine in [
            "CONTRACT.pdf",
            "COM.mp4",
            "COM0.mp4",
            "COM10.mp4",
            "LPTX.mp4",
            "my CON.mp4",
            "film.CON",
            "NULL",
        ] {
            assert_eq!(safe_name(fine, true), fine);
        }
    }

    #[test]
    fn the_others_keep_what_only_windows_forbids() {
        for name in ["what? <a|b> \"c\" *.mp4", "a\\b.mp4", "CON.mp4", "film."] {
            assert_eq!(safe_name(name, false), name);
        }
        assert_eq!(safe_name("a/b:c\0d.mp4", false), "a-b-c-d.mp4");
    }

    #[test]
    fn a_second_copy_gets_a_number_before_the_extension() {
        let folder = Path::new("/d");
        let taken = |path: &Path| {
            ["/d/Cut 4.1.mp4", "/d/Cut 4.1 2.mp4", "/d/notes"]
                .iter()
                .any(|each| path == Path::new(each))
        };
        assert_eq!(
            free_path(folder, "Cut 4.1.mp4", taken),
            Path::new("/d/Cut 4.1 3.mp4")
        );
        assert_eq!(free_path(folder, "new.png", taken), Path::new("/d/new.png"));
        assert_eq!(free_path(folder, "notes", taken), Path::new("/d/notes 2"));
    }

    #[test]
    fn a_file_that_alm_makes_never_takes_the_place_of_another() {
        let folder = tempfile::tempdir().unwrap();
        // It may be the first thing that ever goes there.
        let downloads = folder.path().join("Downloads");
        let first = keep(&downloads, "a.zip", b"one").unwrap();
        let second = keep(&downloads, "a.zip", b"two").unwrap();
        assert_eq!(first, downloads.join("a.zip"));
        assert_eq!(second, downloads.join("a 2.zip"));
        assert_eq!(fs::read(first).unwrap(), b"one");
        assert_eq!(fs::read(second).unwrap(), b"two");
        assert_eq!(fs::read_dir(&downloads).unwrap().count(), 2);
        // There is a file where the folder should be.
        assert!(keep(&downloads.join("a.zip"), "b.zip", b"").is_err());
    }

    const AT_ONCE: usize = 16;

    /// What each of so many was given to keep, all under one name and from the same moment on, and where it went.
    fn keep_at_once(folder: &Path, round: usize) -> Vec<(PathBuf, String)> {
        let start = std::sync::Barrier::new(AT_ONCE);
        let one = &|each: usize| {
            let bytes = format!("{round} {each} ").repeat(5_000);
            start.wait();
            (keep(folder, "a.zip", bytes.as_bytes()).unwrap(), bytes)
        };
        std::thread::scope(|scope| {
            // An array, because all have to be there before anybody waits for the first.
            let all: [_; AT_ONCE] = std::array::from_fn(|each| scope.spawn(move || one(each)));
            all.map(|each| each.join().unwrap()).into()
        })
    }

    /// Two exports in one second have one name.
    #[test]
    fn files_that_alm_makes_at_the_same_moment_all_stay() {
        let folder = tempfile::tempdir().unwrap();
        // A crash left this one behind, and it isn't theirs either.
        let left = folder.path().join("a 3.zip.download");
        fs::write(&left, "left").unwrap();
        for round in 1..=10 {
            for (done, bytes) in keep_at_once(folder.path(), round) {
                assert!(fs::read_to_string(&done).unwrap() == bytes, "{done:?}");
            }
            // Each has one of its own, and nobody left a part or an empty one.
            let there = fs::read_dir(folder.path()).unwrap().count();
            assert_eq!(there, round * AT_ONCE + 1);
        }
        assert_eq!(fs::read_to_string(left).unwrap(), "left");
        assert!(!folder.path().join("a 3.zip").exists());
    }

    #[test]
    fn two_downloads_of_one_file_are_never_mistaken_for_each_other() {
        let going = |address: &str, done: &str| Going {
            url: Url::parse(address).unwrap(),
            part: part_of(Path::new(done)),
            done: done.into(),
            ended: None,
        };
        let film = "https://alm.test/media/ab";
        let url = Url::parse(film).unwrap();
        let other = Url::parse("https://alm.test/media/cd").unwrap();
        // The first is cut off at 10 bytes. The second has all 90.
        let size = |part: &Path| {
            if part == Path::new("/d/a.mp4.download") {
                10
            } else {
                90
            }
        };
        for order in [[true, false], [false, true]] {
            let mut all = vec![
                going(film, "/d/a.mp4"),
                going(other.as_str(), "/d/b.mp4"),
                going(film, "/d/a 2.mp4"),
            ];
            assert!(end(&mut all, &url, order[0], size).is_empty());
            let settled: Vec<_> = end(&mut all, &url, order[1], size)
                .into_iter()
                .map(|(each, whole)| (each.done, whole))
                .collect();
            assert_eq!(
                settled,
                [("/d/a 2.mp4".into(), true), ("/d/a.mp4".into(), false)]
            );
            assert_eq!(
                end(&mut all, &other, true, size).len(),
                1,
                "another file waits for nobody"
            );
            assert!(end(&mut all, &other, true, size).is_empty());
        }
    }
}
